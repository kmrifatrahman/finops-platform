import { createClient } from '@clickhouse/client';
import { clickHouseLogger, connectionResourceCosts } from '@finops/analytics';
import { throttledErrorLog, type WorkerEnv } from '@finops/config';
import { createCloudInventorySource, createSampleInventorySource } from '@finops/connectors';
import {
  SCAN_CONNECTION_JOB,
  SCAN_JOB_ATTEMPTS,
  SCAN_JOB_BACKOFF_MS,
  SCAN_QUEUE,
  scanConnectionJobSchema,
} from '@finops/contracts';
import { createDb } from '@finops/db';
import { Queue, Worker } from 'bullmq';
import { type Redis } from 'ioredis';
import pg from 'pg';
import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';
import { startSchedules } from '../ingestion/runtime.js';
import { billedCosts } from './costs.js';
import { createScanRepository, type ScanPlanRepository } from './repository.js';
import { SCAN_FAILED_MESSAGE, scanConnection } from './scan.js';

export const PLAN_SCANS_JOB = 'plan-scans';
const PLAN_EVERY_MS = 5 * 60 * 1000;
const SCAN_EVERY_MS = 24 * 60 * 60 * 1000;
const STALE_RUNNING_MS = 30 * 60 * 1000;
const QUEUED_GRACE_MS = 2 * 60 * 1000;

/** Queues the daily scans, and picks up runs whose job or worker was lost. */
export async function planScans(deps: {
  repo: ScanPlanRepository;
  enqueue(runId: string): Promise<void>;
  now?: () => Date;
}): Promise<{ queued: number; stale: number }> {
  const now = (deps.now ?? (() => new Date()))().getTime();
  const stale = await deps.repo.failStaleRuns(
    new Date(now - STALE_RUNNING_MS),
    'The scan stopped responding and was abandoned.',
  );
  const lost = await deps.repo.queuedRuns(new Date(now - QUEUED_GRACE_MS));
  const due = await deps.repo.createDueRuns(new Date(now - SCAN_EVERY_MS));
  for (const runId of [...lost, ...due]) await deps.enqueue(runId);
  return { queued: lost.length + due.length, stale };
}

/** The job id is the run id, so adding a run twice never scans twice. */
export async function enqueueScan(queue: Queue, runId: string): Promise<void> {
  await queue.add(
    SCAN_CONNECTION_JOB,
    { runId },
    {
      jobId: runId,
      attempts: SCAN_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: SCAN_JOB_BACKOFF_MS },
      removeOnComplete: 200,
      removeOnFail: 500,
    },
  );
}

/** Starts the scan queue, its worker and its schedule. Returns a function that stops them. */
export async function startScanning(
  env: WorkerEnv,
  connection: Redis,
  logger: Logger,
): Promise<() => Promise<void>> {
  const pool = new pg.Pool({ connectionString: env.DATABASE_WORKER_URL, max: 3 });
  pool.on('error', (error) => {
    logger.warn({ err: errorMessage(error) }, 'postgres idle client error');
  });
  const repo = createScanRepository(createDb(pool));
  const ch = createClient({
    url: env.CLICKHOUSE_URL,
    database: env.CLICKHOUSE_DB,
    username: env.CLICKHOUSE_INGEST_USER,
    password: env.CLICKHOUSE_INGEST_PASSWORD,
    request_timeout: 2 * 60_000,
    log: { LoggerClass: clickHouseLogger(logger) },
  });
  const source =
    env.INGESTION_SOURCE === 'sample'
      ? createSampleInventorySource()
      : createCloudInventorySource({
          awsAccessMode: env.AWS_ACCESS_MODE,
          onError: (area, region, error) => {
            logger.warn(
              { area, region, err: errorMessage(error).slice(0, 500) },
              'scan read failed',
            );
          },
        });

  const queue = new Queue(SCAN_QUEUE, { connection });
  queue.on(
    'error',
    throttledErrorLog((f) => {
      logger.error(f, 'scan queue error');
    }),
  );
  const enqueue = (runId: string) => enqueueScan(queue, runId);

  const worker = new Worker(
    SCAN_QUEUE,
    async (job) => {
      switch (job.name) {
        case SCAN_CONNECTION_JOB:
          return scanConnection(
            {
              repo,
              source,
              costs: async (c) =>
                billedCosts(
                  await connectionResourceCosts(ch, { tenantId: c.tenantId, connectionId: c.id }),
                ),
              logger,
            },
            {
              runId: scanConnectionJobSchema.parse(job.data).runId,
              attempt: job.attemptsMade + 1,
              maxAttempts: job.opts.attempts ?? 1,
            },
          );
        case PLAN_SCANS_JOB:
          return planScans({ repo, enqueue });
        default:
          throw new Error(`Unknown scan job type: ${job.name}`);
      }
    },
    { connection, concurrency: 2 },
  );
  worker.on('failed', (job, error) => {
    logger.error({ jobId: job?.id, jobName: job?.name, err: errorMessage(error) }, 'job failed');
    // BullMQ gives up on a job whose worker died without running our own error handling.
    const payload = scanConnectionJobSchema.safeParse(job?.data);
    if (job?.name !== SCAN_CONNECTION_JOB || !payload.success) return;
    if (!/stalled/i.test(error.message)) return;
    repo.failRunIfActive(payload.data.runId, SCAN_FAILED_MESSAGE).catch((failure: unknown) => {
      logger.warn({ err: errorMessage(failure) }, 'could not mark an abandoned scan as failed');
    });
  });
  worker.on(
    'error',
    throttledErrorLog((f) => {
      logger.error(f, 'scan worker error');
    }),
  );

  await startSchedules(queue, [
    {
      name: PLAN_SCANS_JOB,
      everyMs: PLAN_EVERY_MS,
      opts: { removeOnComplete: 5, removeOnFail: 50 },
    },
  ]);
  logger.info({ queue: SCAN_QUEUE, source: source.kind }, 'scanning started');

  return async () => {
    await Promise.allSettled([worker.close(), queue.close()]);
    await Promise.allSettled([pool.end(), ch.close()]);
  };
}
