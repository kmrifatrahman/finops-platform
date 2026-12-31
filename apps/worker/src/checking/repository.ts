import { cloudConnections, connectionChecks, type Db, ingestionRuns, scanRuns } from '@finops/db';
import { and, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm';
import { type CheckRepository } from './check.js';

export interface CheckPlanRepository {
  /** Asks for a check of every AWS connection that is waiting for its setup. */
  requestAutomaticChecks(createdAfter: Date, createdBefore: Date): Promise<string[]>;
  /** Checks still queued or running although they were asked for before `before`. */
  unfinishedChecks(before: Date): Promise<string[]>;
  /** Creates a run, or returns null when one is already queued or running. */
  createScanRun(connection: { id: string; tenantId: string }): Promise<string | null>;
  createSyncRun(connection: { id: string; tenantId: string }): Promise<string | null>;
}

/** Postgres access for connection checks, as the finops_worker role. */
export function createCheckRepository(db: Db): CheckRepository & CheckPlanRepository {
  return {
    async get(connectionId) {
      const [row] = await db
        .select({
          id: cloudConnections.id,
          tenantId: cloudConnections.tenantId,
          provider: cloudConnections.provider,
          config: cloudConnections.config,
          externalId: cloudConnections.externalId,
          status: cloudConnections.status,
          lastSyncAt: cloudConnections.lastSyncAt,
          checkStatus: connectionChecks.status,
        })
        .from(connectionChecks)
        .innerJoin(cloudConnections, eq(cloudConnections.id, connectionChecks.connectionId))
        .where(eq(connectionChecks.connectionId, connectionId));
      if (!row) return null;
      const { status, lastSyncAt, checkStatus, ...connection } = row;
      return { connection, status, lastSyncAt, checkStatus };
    },

    async markRunning(connectionId, source) {
      await db
        .update(connectionChecks)
        .set({ status: 'running', source })
        .where(eq(connectionChecks.connectionId, connectionId));
    },

    finish: (connectionId, outcome, now) =>
      db.transaction(async (tx) => {
        await tx
          .update(connectionChecks)
          .set({ status: 'done', items: outcome.items, error: outcome.error, finishedAt: now })
          .where(eq(connectionChecks.connectionId, connectionId));
        if (outcome.error === null) {
          await tx
            .update(cloudConnections)
            .set({ lastCheckedAt: now, updatedAt: now, ...outcome.connection })
            .where(eq(cloudConnections.id, connectionId));
        }
      }),

    async requestAutomaticChecks(createdAfter, createdBefore) {
      const waiting = await db
        .select({ connectionId: cloudConnections.id, tenantId: cloudConnections.tenantId })
        .from(cloudConnections)
        .leftJoin(connectionChecks, eq(connectionChecks.connectionId, cloudConnections.id))
        .where(
          and(
            eq(cloudConnections.provider, 'aws'),
            eq(cloudConnections.status, 'pending'),
            gt(cloudConnections.createdAt, createdAfter),
            lt(cloudConnections.createdAt, createdBefore),
            or(isNull(connectionChecks.status), eq(connectionChecks.status, 'done')),
          ),
        );
      if (waiting.length === 0) return [];
      const rows = await db
        .insert(connectionChecks)
        .values(waiting)
        .onConflictDoUpdate({
          target: connectionChecks.connectionId,
          set: { status: 'queued', requestedBy: null, requestedAt: new Date() },
          setWhere: eq(connectionChecks.status, 'done'),
        })
        .returning({ id: connectionChecks.connectionId });
      return rows.map((r) => r.id);
    },

    async unfinishedChecks(before) {
      const rows = await db
        .select({ id: connectionChecks.connectionId })
        .from(connectionChecks)
        .where(
          and(
            inArray(connectionChecks.status, ['queued', 'running']),
            lt(connectionChecks.requestedAt, before),
          ),
        );
      return rows.map((r) => r.id);
    },

    async createScanRun({ id, tenantId }) {
      const [row] = await db
        .insert(scanRuns)
        .values({ tenantId, connectionId: id, trigger: 'schedule' })
        .onConflictDoNothing()
        .returning({ id: scanRuns.id });
      return row?.id ?? null;
    },

    async createSyncRun({ id, tenantId }) {
      const [row] = await db
        .insert(ingestionRuns)
        .values({ tenantId, connectionId: id, trigger: 'schedule' })
        .onConflictDoNothing()
        .returning({ id: ingestionRuns.id });
      return row?.id ?? null;
    },
  };
}
