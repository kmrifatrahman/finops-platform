import { throttledErrorLog, type WorkerEnv } from '@finops/config';
import { createCloudChecker, createSampleChecker } from '@finops/connectors';
import {
  CHECK_CONNECTION_JOB,
  CHECK_QUEUE,
  checkConnectionJobSchema,
  INGESTION_QUEUE,
  SCAN_QUEUE,
} from '@finops/contracts';
import { createDb } from '@finops/db';
import { Queue, Worker } from 'bullmq';
import { type Redis } from 'ioredis';
import pg from 'pg';
import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';
import { enqueueSync, startSchedules } from '../ingestion/runtime.js';
import { enqueueScan } from '../scanning/runtime.js';
import { checkConnection } from './check.js';
import { type CheckPlanRepository, createCheckRepository } from './repository.js';

export const PLAN_CHECKS_JOB = 'plan-checks';
const PLAN_EVERY_MS = 5 * 60 * 1000;
/** Look by ourselves whether a new customer has finished the setup: from two minutes to a week. */
const FIRST_LOOK_MS = 2 * 60 * 1000;
const LAST_LOOK_MS = 7 * 24 * 60 * 60 * 1000;
/** A check takes seconds; after this its job or worker was lost, so it is queued again. */
const LOST_MS = 5 * 60 * 1000;

export async function planChecks(deps: {
  repo: CheckPlanRepository;
  enqueue(connectionId: string): Promise<void>;
  now?: () => Date;
}): Promise<{ queued: number }> {
  const now = (deps.now ?? (() => new Date()))().getTime();
  const lost = await deps.repo.unfinishedChecks(new Date(now - LOST_MS));
  const waiting = await deps.repo.requestAutomaticChecks(
    new Date(now - LAST_LOOK_MS),
    new Date(now - FIRST_LOOK_MS),
  );
  for (const id of [...lost, ...waiting]) await deps.enqueue(id);
  return { queued: lost.length + waiting.length };
}

/** Starts the queue for connection checks, its worker and its schedule. Returns a stop function. */
export async function startChecking(
  env: WorkerEnv,
  connection: Redis,
  logger: Logger,
): Promise<() => Promise<void>> {
  const pool = new pg.Pool({ connectionString: env.DATABASE_WORKER_URL, max: 2 });
  pool.on('error', (error) => {
    logger.warn({ err: errorMessage(error) }, 'postgres idle client error');
  });
  const repo = createCheckRepository(createDb(pool));
  const checker =
    env.INGESTION_SOURCE === 'sample'
      ? createSampleChecker()
      : createCloudChecker({ awsAccessMode: env.AWS_ACCESS_MODE });

  const open = (name: string) => {
    const queue = new Queue(name, { connection });
    queue.on(
      'error',
      throttledErrorLog((f) => {
        logger.error(f, `${name} queue error`);
      }),
    );
    return queue;
  };
  const queue = open(CHECK_QUEUE);
  const scans = open(SCAN_QUEUE);
  const syncs = open(INGESTION_QUEUE);

  const worker = new Worker(
    CHECK_QUEUE,
    async (job) => {
      switch (job.name) {
        case CHECK_CONNECTION_JOB:
          return checkConnection(
            {
              repo,
              checker,
              startScan: async (c) => {
                const runId = await repo.createScanRun(c);
                if (runId) await enqueueScan(scans, runId);
              },
              startSync: async (c) => {
                const runId = await repo.createSyncRun(c);
                if (runId) {
                  await enqueueSync(syncs, { runId, tenantId: c.tenantId, connectionId: c.id });
                }
              },
              logger,
            },
            {
              connectionId: checkConnectionJobSchema.parse(job.data).connectionId,
              attempt: job.attemptsMade + 1,
              maxAttempts: job.opts.attempts ?? 1,
            },
          );
        case PLAN_CHECKS_JOB:
          return planChecks({
            repo,
            enqueue: async (connectionId) => {
              await queue.add(
                CHECK_CONNECTION_JOB,
                { connectionId },
                { removeOnComplete: true, removeOnFail: 100 },
              );
            },
          });
        default:
          throw new Error(`Unknown check job type: ${job.name}`);
      }
    },
    { connection, concurrency: 4 },
  );
  worker.on('failed', (job, error) => {
    logger.error({ jobId: job?.id, jobName: job?.name, err: errorMessage(error) }, 'job failed');
  });
  worker.on(
    'error',
    throttledErrorLog((f) => {
      logger.error(f, 'check worker error');
    }),
  );

  await startSchedules(queue, [
    {
      name: PLAN_CHECKS_JOB,
      everyMs: PLAN_EVERY_MS,
      opts: { removeOnComplete: 5, removeOnFail: 50 },
    },
  ]);
  logger.info({ queue: CHECK_QUEUE, source: checker.kind }, 'connection checks started');

  return async () => {
    await Promise.allSettled([worker.close(), queue.close(), scans.close(), syncs.close()]);
    await pool.end();
  };
}
