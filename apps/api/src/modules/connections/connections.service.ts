import { randomBytes } from 'node:crypto';
import { type ApiEnv } from '@finops/config';
import { onboardingFor, type PlatformIdentity } from '@finops/connectors';
import {
  type Connection,
  connectionSchema,
  type CreateConnection,
  type Onboarding,
} from '@finops/contracts';
import { cloudConnections, type Db, withContext } from '@finops/db';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { type AppRequest, type Principal, type TenantContext } from '../../common/index.js';
import { API_ENV, DB } from '../../infra/tokens.js';
import { AuditService } from '../audit/index.js';

type Row = typeof cloudConnections.$inferSelect;

const isUniqueViolation = (error: unknown): boolean =>
  (error as { cause?: { code?: unknown } } | null)?.cause?.code === '23505';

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
  private readonly platform: PlatformIdentity;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_ENV) env: ApiEnv,
    private readonly audit: AuditService,
  ) {
    this.platform = {
      awsPrincipalArn: env.AWS_PLATFORM_ROLE_ARN,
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
      if (isUniqueViolation(error)) {
        throw new ConflictException('A connection with this name already exists');
      }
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
}
