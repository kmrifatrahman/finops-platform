import { type Queue } from 'bullmq';
import { type Redis } from 'ioredis';
import { type Logger } from 'pino';

/** Queue for platform housekeeping jobs (heartbeat now; cleanup and digests later). */
export const SYSTEM_QUEUE = 'system';
export const HEARTBEAT_JOB = 'heartbeat';
/** Redis key holding the ISO time of the last heartbeat; expires if the worker stops. */
export const HEARTBEAT_KEY = 'worker:heartbeat';

export interface HeartbeatDeps {
  redis: Pick<Redis, 'set'>;
  logger: Pick<Logger, 'info'>;
  intervalMs: number;
  now?: () => Date;
}

/** Records that the worker is alive. The key outlives three missed beats before expiring. */
export async function processHeartbeat(
  jobId: string | undefined,
  { redis, logger, intervalMs, now = () => new Date() }: HeartbeatDeps,
): Promise<{ at: string }> {
  const at = now().toISOString();
  await redis.set(HEARTBEAT_KEY, at, 'PX', intervalMs * 3);
  logger.info({ jobId, at }, 'worker heartbeat');
  return { at };
}

/** Creates or updates the repeatable heartbeat. Idempotent across restarts and replicas. */
export async function scheduleHeartbeat(
  queue: Pick<Queue, 'upsertJobScheduler'>,
  intervalMs: number,
): Promise<void> {
  await queue.upsertJobScheduler(
    HEARTBEAT_JOB,
    { every: intervalMs },
    { name: HEARTBEAT_JOB, opts: { removeOnComplete: 100, removeOnFail: 500 } },
  );
}
