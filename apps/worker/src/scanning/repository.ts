import { type SourceConnection } from '@finops/connectors';
import { cloudConnections, type Db, recommendations, scanRuns } from '@finops/db';
import { type Finding } from '@finops/recommendations';
import { and, eq, gt, inArray, isNotNull, lt, ne, notExists, or } from 'drizzle-orm';
import { type ScanRepository } from './scan.js';
import { isFixed, type KnownRecommendation, whenFoundAgain } from './status.js';

export interface ScanPlanRepository {
  /** Creates a scheduled run for every working AWS connection without a run since `since`. */
  createDueRuns(since: Date): Promise<string[]>;
  queuedRuns(before: Date): Promise<string[]>;
  failStaleRuns(before: Date, error: string): Promise<number>;
  failRunIfActive(runId: string, error: string): Promise<boolean>;
}

const ACTIVE = ['queued', 'running'] as const;

const content = (f: Finding) => ({
  severity: f.severity,
  effort: f.effort,
  risk: f.risk,
  confidence: f.confidence,
  title: f.title,
  why: f.why,
  check: f.check,
  steps: f.steps,
  command: f.command,
  monthlySaving: f.monthlySaving === null ? null : f.monthlySaving.toFixed(2),
  currency: f.currency,
  resourceCount: f.resourceCount,
  resources: f.resources,
});

/** Postgres access for scans, as the finops_worker role. */
export function createScanRepository(db: Db): ScanRepository & ScanPlanRepository {
  return {
    async createDueRuns(since) {
      const due = await db
        .select({ id: cloudConnections.id, tenantId: cloudConnections.tenantId })
        .from(cloudConnections)
        .where(
          and(
            eq(cloudConnections.provider, 'aws'),
            ne(cloudConnections.status, 'disabled'),
            // Until a check or a sync worked, the customer may not have set up access yet.
            or(isNotNull(cloudConnections.lastSyncAt), eq(cloudConnections.status, 'healthy')),
            notExists(
              db
                .select({ id: scanRuns.id })
                .from(scanRuns)
                .where(
                  and(
                    eq(scanRuns.connectionId, cloudConnections.id),
                    gt(scanRuns.createdAt, since),
                  ),
                ),
            ),
          ),
        );
      if (due.length === 0) return [];
      const rows = await db
        .insert(scanRuns)
        .values(
          due.map((c) => ({
            tenantId: c.tenantId,
            connectionId: c.id,
            trigger: 'schedule' as const,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: scanRuns.id });
      return rows.map((r) => r.id);
    },

    async queuedRuns(before) {
      const rows = await db
        .select({ id: scanRuns.id })
        .from(scanRuns)
        .where(and(eq(scanRuns.status, 'queued'), lt(scanRuns.createdAt, before)));
      return rows.map((r) => r.id);
    },

    async failStaleRuns(before, error) {
      const rows = await db
        .update(scanRuns)
        .set({ status: 'failed', error, finishedAt: new Date() })
        .where(and(eq(scanRuns.status, 'running'), lt(scanRuns.startedAt, before)))
        .returning({ id: scanRuns.id });
      return rows.length;
    },

    async failRunIfActive(runId, error) {
      const rows = await db
        .update(scanRuns)
        .set({ status: 'failed', error, finishedAt: new Date() })
        .where(and(eq(scanRuns.id, runId), inArray(scanRuns.status, [...ACTIVE])))
        .returning({ id: scanRuns.id });
      return rows.length > 0;
    },

    async getRun(runId) {
      const [row] = await db
        .select({
          status: scanRuns.status,
          id: cloudConnections.id,
          tenantId: cloudConnections.tenantId,
          provider: cloudConnections.provider,
          config: cloudConnections.config,
          externalId: cloudConnections.externalId,
        })
        .from(scanRuns)
        .innerJoin(cloudConnections, eq(cloudConnections.id, scanRuns.connectionId))
        .where(eq(scanRuns.id, runId));
      if (!row) return null;
      const { status, ...connection } = row;
      return { status, connection };
    },

    async markRunning(runId, source) {
      await db
        .update(scanRuns)
        .set({ status: 'running', source, startedAt: new Date(), error: null })
        .where(and(eq(scanRuns.id, runId), inArray(scanRuns.status, [...ACTIVE])));
    },

    async markRetrying(runId, error) {
      await db.update(scanRuns).set({ status: 'queued', error }).where(eq(scanRuns.id, runId));
    },

    async markFailed(runId, error) {
      await db
        .update(scanRuns)
        .set({ status: 'failed', error, finishedAt: new Date() })
        .where(eq(scanRuns.id, runId));
    },

    complete: (runId, connection: SourceConnection, result, summary, now) =>
      db.transaction(async (tx) => {
        const [run] = await tx
          .update(scanRuns)
          .set({ status: 'succeeded', ...summary, error: null, finishedAt: now })
          .where(eq(scanRuns.id, runId))
          .returning({ id: scanRuns.id });
        if (!run) return false; // the connection, and with it the run, was deleted meanwhile

        // Locked, so a decision someone makes right now is not overwritten.
        const rows = await tx
          .select({
            id: recommendations.id,
            key: recommendations.key,
            ruleId: recommendations.ruleId,
            status: recommendations.status,
            snoozedUntil: recommendations.snoozedUntil,
            resourceCount: recommendations.resourceCount,
            resources: recommendations.resources,
          })
          .from(recommendations)
          .where(eq(recommendations.connectionId, connection.id))
          .for('update');
        const known = new Map<string, KnownRecommendation & { id: string }>(
          rows.map((r) => [r.key, r]),
        );
        const changed = (status: KnownRecommendation['status'], note: string | null) => ({
          status,
          statusNote: note,
          statusChangedBy: null,
          statusChangedAt: now,
          snoozedUntil: null,
        });

        for (const finding of result.findings) {
          const before = known.get(finding.key);
          known.delete(finding.key);
          if (!before) {
            await tx.insert(recommendations).values({
              tenantId: connection.tenantId,
              connectionId: connection.id,
              key: finding.key,
              ruleId: finding.ruleId,
              pillar: finding.pillar,
              ...content(finding),
              firstSeenAt: now,
              lastSeenAt: now,
            });
            continue;
          }
          const change = whenFoundAgain(before, finding, now);
          await tx
            .update(recommendations)
            .set({
              ...content(finding),
              lastSeenAt: now,
              ...(change ? changed(change.status, change.note) : {}),
            })
            .where(eq(recommendations.id, before.id));
        }

        const incomplete = new Set(result.incompleteRules);
        const fixed = [...known.values()].filter((k) => isFixed(k, incomplete)).map((k) => k.id);
        if (fixed.length > 0) {
          await tx
            .update(recommendations)
            .set(changed('resolved', 'The latest scan no longer finds this.'))
            .where(inArray(recommendations.id, fixed));
        }
        return true;
      }),
  };
}
