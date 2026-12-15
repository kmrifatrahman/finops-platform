import { type SyncConnectionJob } from '@finops/contracts';
import { type Logger } from 'pino';
import { type IngestionRepository } from './repository.js';

export interface PlanDeps {
  repo: IngestionRepository;
  enqueue(job: SyncConnectionJob): Promise<void>;
  logger: Pick<Logger, 'info'>;
  now?: () => Date;
}

const STALE_RUNNING_MS = 2 * 60 * 60 * 1000;
const QUEUED_GRACE_MS = 2 * 60 * 1000;

/**
 * Every few minutes: abandon runs stuck in `running` and re-enqueue queued runs whose job may have
 * been lost (e.g. the API recorded the run but Redis was briefly unreachable). Job id = run id, so
 * re-enqueueing never duplicates a job that is still waiting.
 */
export async function recoverRuns(
  deps: Omit<PlanDeps, 'logger'>,
): Promise<{ requeued: number; stale: number }> {
  const now = (deps.now ?? (() => new Date()))();
  const stale = await deps.repo.failStaleRuns(new Date(now.getTime() - STALE_RUNNING_MS));
  const waiting = await deps.repo.queuedRuns(new Date(now.getTime() - QUEUED_GRACE_MS));
  for (const run of waiting) {
    await deps.enqueue({ runId: run.id, tenantId: run.tenantId, connectionId: run.connectionId });
  }
  return { requeued: waiting.length, stale };
}

/**
 * Scheduled planning: abandon runs stuck in `running`, re-enqueue queued runs whose job may have
 * been lost (job id = run id, so this never duplicates), and queue a sync for every connection that
 * has no active run.
 */
export async function planIngestion(deps: PlanDeps): Promise<{ queued: number; stale: number }> {
  const { stale } = await recoverRuns(deps);
  let queued = 0;
  for (const connection of await deps.repo.activeConnections()) {
    const runId = await deps.repo.createScheduledRun(connection);
    if (!runId) continue;
    await deps.enqueue({ runId, tenantId: connection.tenantId, connectionId: connection.id });
    queued += 1;
  }
  deps.logger.info({ queued, stale }, 'ingestion planned');
  return { queued, stale };
}
