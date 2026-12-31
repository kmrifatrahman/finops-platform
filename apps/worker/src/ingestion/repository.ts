import { cloudConnections, connectionPurges, type Db, ingestionRuns } from '@finops/db';
import { and, asc, eq, inArray, isNull, lt, ne, not, sql } from 'drizzle-orm';
import { type SourceConnection } from '@finops/connectors';

/** Postgres access for ingestion, as the finops_worker role (ADR-020). */
export interface RunWithConnection {
  run: { id: string; status: string; attempts: number };
  connection: SourceConnection & { lastSyncAt: Date | null; createdAt: Date };
}

export interface IngestionRepository {
  activeConnections(): Promise<{ id: string; tenantId: string }[]>;
  /** Creates a queued scheduled run, or returns null if the connection already has an active run. */
  createScheduledRun(connection: { id: string; tenantId: string }): Promise<string | null>;
  /** Queued runs created before `before`, to (re)enqueue: a lost enqueue never strands a run. */
  queuedRuns(before: Date): Promise<{ id: string; tenantId: string; connectionId: string }[]>;
  /** Fails runs stuck in `running` since before `before` (e.g. the worker died). */
  failStaleRuns(before: Date): Promise<number>;
  getRun(runId: string): Promise<RunWithConnection | null>;
  markRunning(runId: string, source: 'sample' | 'cloud'): Promise<void>;
  markRetrying(runId: string, error: string): Promise<void>;
  markSucceeded(runId: string, periods: string[], rowsLoaded: number): Promise<void>;
  /** Without a connectionId only the run fails; the connection keeps its status. */
  markFailed(runId: string, connectionId: string | null, error: string): Promise<void>;
  /** Fails a run that is still queued or running (the queue gave up on it without our handler). */
  failRunIfActive(runId: string, error: string): Promise<boolean>;
  markConnectionSynced(connectionId: string): Promise<void>;
  connectionExists(connectionId: string): Promise<boolean>;
  /** Connections recorded as deleted whose analytics data is not yet removed, oldest first. */
  pendingPurges(limit: number): Promise<{ connectionId: string; tenantId: string }[]>;
  markPurged(connectionId: string): Promise<void>;
}

export function createIngestionRepository(db: Db): IngestionRepository {
  return {
    activeConnections: () =>
      db
        .select({ id: cloudConnections.id, tenantId: cloudConnections.tenantId })
        .from(cloudConnections)
        .where(
          and(
            ne(cloudConnections.status, 'disabled'),
            // Still being set up: the connection check starts the first sync.
            not(
              and(eq(cloudConnections.provider, 'aws'), eq(cloudConnections.status, 'pending')) ??
                sql`false`,
            ),
          ),
        ),

    async createScheduledRun(connection) {
      const [row] = await db
        .insert(ingestionRuns)
        .values({ tenantId: connection.tenantId, connectionId: connection.id, trigger: 'schedule' })
        .onConflictDoNothing()
        .returning({ id: ingestionRuns.id });
      return row?.id ?? null;
    },

    queuedRuns: (before) =>
      db
        .select({
          id: ingestionRuns.id,
          tenantId: ingestionRuns.tenantId,
          connectionId: ingestionRuns.connectionId,
        })
        .from(ingestionRuns)
        .where(and(eq(ingestionRuns.status, 'queued'), lt(ingestionRuns.createdAt, before))),

    async failStaleRuns(before) {
      const rows = await db
        .update(ingestionRuns)
        .set({
          status: 'failed',
          error: 'The sync stopped responding and was abandoned.',
          finishedAt: new Date(),
        })
        .where(and(eq(ingestionRuns.status, 'running'), lt(ingestionRuns.startedAt, before)))
        .returning({ id: ingestionRuns.id });
      return rows.length;
    },

    async getRun(runId) {
      const [row] = await db
        .select({
          id: ingestionRuns.id,
          status: ingestionRuns.status,
          attempts: ingestionRuns.attempts,
          connectionId: cloudConnections.id,
          tenantId: cloudConnections.tenantId,
          provider: cloudConnections.provider,
          config: cloudConnections.config,
          externalId: cloudConnections.externalId,
          lastSyncAt: cloudConnections.lastSyncAt,
          createdAt: cloudConnections.createdAt,
        })
        .from(ingestionRuns)
        .innerJoin(cloudConnections, eq(cloudConnections.id, ingestionRuns.connectionId))
        .where(eq(ingestionRuns.id, runId));
      if (!row) return null;
      return {
        run: { id: row.id, status: row.status, attempts: row.attempts },
        connection: {
          id: row.connectionId,
          tenantId: row.tenantId,
          provider: row.provider,
          config: row.config,
          externalId: row.externalId,
          lastSyncAt: row.lastSyncAt,
          createdAt: row.createdAt,
        },
      };
    },

    async markRunning(runId, source) {
      await db
        .update(ingestionRuns)
        .set({
          status: 'running',
          source,
          attempts: sql`${ingestionRuns.attempts} + 1`,
          startedAt: new Date(),
          error: null,
        })
        .where(
          and(eq(ingestionRuns.id, runId), inArray(ingestionRuns.status, ['queued', 'running'])),
        );
    },

    async markRetrying(runId, error) {
      await db
        .update(ingestionRuns)
        .set({ status: 'queued', error })
        .where(eq(ingestionRuns.id, runId));
    },

    async markSucceeded(runId, periods, rowsLoaded) {
      await db
        .update(ingestionRuns)
        .set({ status: 'succeeded', periods, rowsLoaded, error: null, finishedAt: new Date() })
        .where(eq(ingestionRuns.id, runId));
    },

    async markFailed(runId, connectionId, error) {
      await db
        .update(ingestionRuns)
        .set({ status: 'failed', error, finishedAt: new Date() })
        .where(eq(ingestionRuns.id, runId));
      if (connectionId === null) return;
      await db
        .update(cloudConnections)
        .set({ status: 'error', lastError: error, updatedAt: new Date() })
        .where(eq(cloudConnections.id, connectionId));
    },

    async connectionExists(connectionId) {
      const rows = await db
        .select({ id: cloudConnections.id })
        .from(cloudConnections)
        .where(eq(cloudConnections.id, connectionId));
      return rows.length > 0;
    },

    pendingPurges: (limit) =>
      db
        .select({
          connectionId: connectionPurges.connectionId,
          tenantId: connectionPurges.tenantId,
        })
        .from(connectionPurges)
        .where(isNull(connectionPurges.purgedAt))
        .orderBy(asc(connectionPurges.deletedAt))
        .limit(limit),

    async markPurged(connectionId) {
      await db
        .update(connectionPurges)
        .set({ purgedAt: new Date() })
        .where(eq(connectionPurges.connectionId, connectionId));
    },

    async failRunIfActive(runId, error) {
      const [row] = await db
        .update(ingestionRuns)
        .set({ status: 'failed', error, finishedAt: new Date() })
        .where(
          and(eq(ingestionRuns.id, runId), inArray(ingestionRuns.status, ['queued', 'running'])),
        )
        .returning({ connectionId: ingestionRuns.connectionId });
      if (!row) return false;
      await db
        .update(cloudConnections)
        .set({ status: 'error', lastError: error, updatedAt: new Date() })
        .where(eq(cloudConnections.id, row.connectionId));
      return true;
    },

    async markConnectionSynced(connectionId) {
      const now = new Date();
      await db
        .update(cloudConnections)
        .set({ status: 'healthy', lastError: null, lastSyncAt: now, updatedAt: now })
        .where(eq(cloudConnections.id, connectionId));
    },
  };
}
