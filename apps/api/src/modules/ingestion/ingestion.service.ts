import { type IngestionRun, ingestionRunSchema } from '@finops/contracts';
import { type Db, ingestionRuns, withContext } from '@finops/db';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { type AppRequest, type Principal, type TenantContext } from '../../common/index.js';
import { errorMessage } from '../../error-message.js';
import { DB } from '../../infra/tokens.js';
import { AuditService } from '../audit/index.js';
import { ConnectionsService } from '../connections/index.js';
import { SyncQueue } from './sync-queue.js';

type Row = typeof ingestionRuns.$inferSelect;

const RUNS_SHOWN = 20;

const isUniqueViolation = (error: unknown): boolean =>
  (error as { cause?: { code?: unknown } } | null)?.cause?.code === '23505';

const toRun = (row: Row): IngestionRun =>
  ingestionRunSchema.parse({
    id: row.id,
    connectionId: row.connectionId,
    trigger: row.trigger,
    source: row.source,
    status: row.status,
    periods: row.periods,
    rowsLoaded: row.rowsLoaded,
    attempts: row.attempts,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  });

/** Ingestion runs (ADR-020). Connections are reached only through ConnectionsService. */
@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly connections: ConnectionsService,
    private readonly audit: AuditService,
    private readonly queue: SyncQueue,
  ) {}

  private ctx(principal: Principal, tenant: TenantContext) {
    return { userId: principal.userId, tenantId: tenant.tenantId };
  }

  async listRuns(
    principal: Principal,
    tenant: TenantContext,
    connectionId: string,
  ): Promise<IngestionRun[]> {
    await this.connections.get(principal, tenant, connectionId); // 404 if not visible
    const rows = await withContext(this.db, this.ctx(principal, tenant), (tx) =>
      tx
        .select()
        .from(ingestionRuns)
        .where(eq(ingestionRuns.connectionId, connectionId))
        .orderBy(desc(ingestionRuns.createdAt))
        .limit(RUNS_SHOWN),
    );
    return rows.map(toRun);
  }

  /**
   * Records a queued manual run, then hands it to the worker. If the queue is unreachable the run
   * stays queued and the worker's planner picks it up later (job id = run id, never duplicated).
   */
  async requestSync(
    principal: Principal,
    tenant: TenantContext,
    connectionId: string,
    req: AppRequest,
  ): Promise<IngestionRun> {
    await this.connections.get(principal, tenant, connectionId);
    let run: IngestionRun;
    try {
      run = await withContext(this.db, this.ctx(principal, tenant), async (tx) => {
        const [row] = await tx
          .insert(ingestionRuns)
          .values({
            tenantId: tenant.tenantId,
            connectionId,
            trigger: 'manual',
            requestedBy: principal.userId,
          })
          .returning();
        if (!row) throw new Error('insert returned no row');
        await this.audit.recordInTx(tx, {
          action: 'connection.sync',
          outcome: 'success',
          principal,
          tenantId: tenant.tenantId,
          targetType: 'cloud_connection',
          targetId: connectionId,
          metadata: { runId: row.id },
          request: req,
        });
        return toRun(row);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('A sync for this connection is already queued or running');
      }
      throw error;
    }

    try {
      await this.queue.enqueue({ runId: run.id, tenantId: tenant.tenantId, connectionId });
    } catch (error) {
      this.logger.warn(`Could not enqueue sync ${run.id}: ${errorMessage(error)}`);
      throw new ServiceUnavailableException(
        'The sync was recorded but the job queue is unavailable. It will start automatically once the queue is back.',
      );
    }
    return run;
  }
}
