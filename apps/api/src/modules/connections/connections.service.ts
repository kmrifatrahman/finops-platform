import { randomBytes } from 'node:crypto';
import { type ApiEnv } from '@finops/config';
import { onboardingFor, type PlatformIdentity } from '@finops/connectors';
import {
  ACCOUNT_ALREADY_CONNECTED,
  type Connection,
  type ConnectionCheck,
  connectionCheckSchema,
  connectionSchema,
  type CreateConnection,
  type Onboarding,
} from '@finops/contracts';
import { cloudConnections, connectionChecks, type Db, withContext } from '@finops/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { type AppRequest, type Principal, type TenantContext } from '../../common/index.js';
import { errorMessage } from '../../error-message.js';
import { API_ENV, DB } from '../../infra/tokens.js';
import { AuditService } from '../audit/index.js';
import { CheckQueue } from './check-queue.js';

type Row = typeof cloudConnections.$inferSelect;

/** The unique index an insert ran into, or null for any other error. */
const violatedIndex = (error: unknown): string | null => {
  const cause = (error as { cause?: { code?: unknown; constraint?: unknown } } | null)?.cause;
  return cause?.code === '23505' ? String(cause.constraint) : null;
};

const toCheck = (row: typeof connectionChecks.$inferSelect): ConnectionCheck =>
  connectionCheckSchema.parse({
    ...row,
    automatic: row.requestedBy === null,
    requestedAt: row.requestedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  });

const toConnection = (row: Row): Connection =>
  connectionSchema.parse({
    id: row.id,
    provider: row.provider,
    name: row.name,
    config: row.config,
    status: row.status,
    externalId: row.externalId,
    lastError: row.lastError,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  });

@Injectable()
export class ConnectionsService {
  private readonly logger = new Logger(ConnectionsService.name);
  private readonly platform: PlatformIdentity;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_ENV) env: ApiEnv,
    private readonly audit: AuditService,
    private readonly checks: CheckQueue,
  ) {
    this.platform = {
      awsPrincipalArn: env.AWS_PLATFORM_ROLE_ARN,
      awsTemplateUrl: env.AWS_TEMPLATE_URL,
      azureAppClientId: env.AZURE_PLATFORM_CLIENT_ID,
      gcpServiceAccount: env.GCP_PLATFORM_SERVICE_ACCOUNT,
    };
  }

  private ctx(principal: Principal, tenant: TenantContext) {
    return { userId: principal.userId, tenantId: tenant.tenantId };
  }

  async list(principal: Principal, tenant: TenantContext): Promise<Connection[]> {
    const rows = await withContext(this.db, this.ctx(principal, tenant), (tx) =>
      tx.select().from(cloudConnections).orderBy(asc(cloudConnections.name)),
    );
    return rows.map(toConnection);
  }

  async get(principal: Principal, tenant: TenantContext, id: string): Promise<Connection> {
    const [row] = await withContext(this.db, this.ctx(principal, tenant), (tx) =>
      tx.select().from(cloudConnections).where(eq(cloudConnections.id, id)),
    );
    // RLS hides other tenants' rows, so "not yours" and "does not exist" look the same.
    if (!row) throw new NotFoundException('Connection not found');
    return toConnection(row);
  }

  async create(
    principal: Principal,
    tenant: TenantContext,
    input: CreateConnection,
    req: AppRequest,
  ): Promise<Connection> {
    try {
      return await withContext(this.db, this.ctx(principal, tenant), async (tx) => {
        const [row] = await tx
          .insert(cloudConnections)
          .values({
            tenantId: tenant.tenantId,
            provider: input.provider,
            name: input.name,
            config: input.config,
            // Unguessable per-connection external ID: stops another CloudOpt customer from pointing
            // a connection at this customer's role (confused deputy).
            externalId: input.provider === 'aws' ? randomBytes(24).toString('hex') : null,
            createdBy: principal.userId,
          })
          .returning();
        if (!row) throw new Error('insert returned no row');
        await this.audit.recordInTx(tx, {
          action: 'connection.create',
          outcome: 'success',
          principal,
          tenantId: tenant.tenantId,
          targetType: 'cloud_connection',
          targetId: row.id,
          metadata: { provider: row.provider, name: row.name },
          request: req,
        });
        return toConnection(row);
      });
    } catch (error) {
      const index = violatedIndex(error);
      if (index === 'cloud_connections_account_uq') {
        throw new ConflictException(ACCOUNT_ALREADY_CONNECTED);
      }
      if (index) throw new ConflictException('A connection with this name already exists');
      throw error;
    }
  }

  async remove(
    principal: Principal,
    tenant: TenantContext,
    id: string,
    req: AppRequest,
  ): Promise<void> {
    await withContext(this.db, this.ctx(principal, tenant), async (tx) => {
      const [row] = await tx
        .delete(cloudConnections)
        .where(eq(cloudConnections.id, id))
        .returning({ provider: cloudConnections.provider, name: cloudConnections.name });
      if (!row) throw new NotFoundException('Connection not found');
      await this.audit.recordInTx(tx, {
        action: 'connection.delete',
        outcome: 'success',
        principal,
        tenantId: tenant.tenantId,
        targetType: 'cloud_connection',
        targetId: id,
        metadata: row,
        request: req,
      });
    });
  }

  async onboarding(principal: Principal, tenant: TenantContext, id: string): Promise<Onboarding> {
    return onboardingFor(await this.get(principal, tenant, id), this.platform);
  }

  async latestCheck(
    principal: Principal,
    tenant: TenantContext,
    id: string,
  ): Promise<ConnectionCheck | null> {
    await this.get(principal, tenant, id); // 404 if not visible
    const [row] = await withContext(this.db, this.ctx(principal, tenant), (tx) =>
      tx.select().from(connectionChecks).where(eq(connectionChecks.connectionId, id)),
    );
    return row ? toCheck(row) : null;
  }

  /** Records the request, then hands it to the worker, which alone can reach customer clouds. */
  async requestCheck(
    principal: Principal,
    tenant: TenantContext,
    id: string,
    req: AppRequest,
  ): Promise<ConnectionCheck> {
    const connection = await this.get(principal, tenant, id);
    if (connection.provider !== 'aws') {
      throw new BadRequestException('Only AWS connections can be checked for now');
    }
    const check = await withContext(this.db, this.ctx(principal, tenant), async (tx) => {
      const request = {
        status: 'queued' as const,
        requestedBy: principal.userId,
        requestedAt: new Date(),
      };
      const [row] = await tx
        .insert(connectionChecks)
        .values({ connectionId: id, tenantId: tenant.tenantId, ...request })
        .onConflictDoUpdate({
          target: connectionChecks.connectionId,
          set: request,
          setWhere: eq(connectionChecks.status, 'done'),
        })
        .returning();
      if (!row) throw new ConflictException('This connection is already being checked');
      await this.audit.recordInTx(tx, {
        action: 'connection.check',
        outcome: 'success',
        principal,
        tenantId: tenant.tenantId,
        targetType: 'cloud_connection',
        targetId: id,
        metadata: {},
        request: req,
      });
      return toCheck(row);
    });
    try {
      await this.checks.enqueue({ connectionId: id });
    } catch (error) {
      this.logger.warn(`Could not enqueue check of ${id}: ${errorMessage(error)}`);
      throw new ServiceUnavailableException(
        'The check was recorded but the job queue is unavailable. It will start automatically once the queue is back.',
      );
    }
    return check;
  }
}
