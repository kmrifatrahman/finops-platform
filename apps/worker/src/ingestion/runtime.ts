import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createClient } from '@clickhouse/client';
import {
  clickHouseLogger,
  discardLoad,
  finalizeLoad,
  loadBillingFile,
  loadEcbRates,
  purgeConnectionData,
  TenantCache,
} from '@finops/analytics';
import { throttledErrorLog, type WorkerEnv } from '@finops/config';
import { type BillingSource, createCloudSource, createSampleSource } from '@finops/connectors';
import {
  INGESTION_QUEUE,
  SYNC_CONNECTION_JOB,
  SYNC_JOB_ATTEMPTS,
  SYNC_JOB_BACKOFF_MS,
  syncConnectionJobSchema,
  type SyncConnectionJob,
} from '@finops/contracts';
import { createDb } from '@finops/db';
import { type JobSchedulerTemplateOptions, Queue, Worker } from 'bullmq';
import { type Redis } from 'ioredis';
import pg from 'pg';
import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';
import { refreshFxRates } from './fx.js';
import { planIngestion, recoverRuns } from './plan.js';
import { purgeDeletedConnections } from './purge.js';
import { LocalDiskRawStore } from './raw-store.js';
import { createIngestionRepository } from './repository.js';
import { onSyncJobGaveUp, syncConnection } from './sync.js';

export const PLAN_INGESTION_JOB = 'plan-ingestion';
export const REFRESH_FX_JOB = 'refresh-fx-rates';
export const MAINTAIN_INGESTION_JOB = 'maintain-ingestion';
/** Removes the data of deleted connections; often, because until then the dashboard still shows it. */
export const PURGE_CONNECTIONS_JOB = 'purge-connections';
const PURGE_EVERY_MS = 20_000;
const MAINTAIN_EVERY_MS = 5 * 60 * 1000;

/** The scheduler part of a BullMQ queue that startSchedules needs (a Queue in production). */
export interface SchedulerQueue {
  getJobScheduler(id: string): Promise<unknown>;
  upsertJobScheduler(
    id: string,
    repeat: { every: number },
    template: { name: string; opts?: JobSchedulerTemplateOptions },
  ): Promise<unknown>;
  add(
    name: string,
    data: object,
    opts: { jobId: string; removeOnComplete: boolean; removeOnFail: boolean },
  ): Promise<unknown>;
}

/**
 * Creates or updates the interval schedulers and makes each job run once now. BullMQ runs a newly
 * created `every` scheduler immediately but an existing one only after its interval, so the extra
 * start-up run is added only when the scheduler already existed (else it would run twice).
 */
export async function startSchedules(
  queue: SchedulerQueue,
  schedules: { name: string; everyMs: number; opts?: JobSchedulerTemplateOptions }[],
): Promise<void> {
  for (const { name, everyMs, opts } of schedules) {
    const existed = Boolean(await queue.getJobScheduler(name));
    await queue.upsertJobScheduler(name, { every: everyMs }, { name, ...(opts ? { opts } : {}) });
    if (existed) {
      await queue.add(
        name,
        {},
        { jobId: `${name}-on-start`, removeOnComplete: true, removeOnFail: true },
      );
    }
  }
}

/** Relative RAW_STORE_DIR resolves from the workspace root (where pnpm-workspace.yaml is). */
export function resolveFromWorkspace(dir: string, start = process.cwd()): string {
  if (isAbsolute(dir)) return dir;
  let current = start;
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return resolve(current, dir);
    const parent = dirname(current);
    if (parent === current) return resolve(start, dir);
    current = parent;
  }
}

export function billingSource(
  env: Pick<WorkerEnv, 'INGESTION_SOURCE' | 'AWS_ACCESS_MODE' | 'AZURE_PLATFORM_CLIENT_ID'>,
): BillingSource {
  if (env.INGESTION_SOURCE === 'sample') return createSampleSource();
  return createCloudSource({
    awsAccessMode: env.AWS_ACCESS_MODE,
    azurePlatformClientId: env.AZURE_PLATFORM_CLIENT_ID,
  });
}

/** The job id is the run id, so adding a run twice never syncs twice. */
export async function enqueueSync(queue: Queue, job: SyncConnectionJob): Promise<void> {
  await queue.add(SYNC_CONNECTION_JOB, job, {
    jobId: job.runId,
    attempts: SYNC_JOB_ATTEMPTS,
    backoff: { type: 'exponential', delay: SYNC_JOB_BACKOFF_MS },
    removeOnComplete: 500,
    removeOnFail: 1000,
  });
}

/** Starts the ingestion queue, its worker and its schedules. Returns a function that stops them. */
export async function startIngestion(
  env: WorkerEnv,
  connection: Redis,
  logger: Logger,
): Promise<() => Promise<void>> {
  const pool = new pg.Pool({ connectionString: env.DATABASE_WORKER_URL, max: 5 });
  pool.on('error', (error) => {
    logger.warn({ err: errorMessage(error) }, 'postgres idle client error');
  });
  const repo = createIngestionRepository(createDb(pool));
  const ch = createClient({
    url: env.CLICKHOUSE_URL,
    database: env.CLICKHOUSE_DB,
    username: env.CLICKHOUSE_INGEST_USER,
    password: env.CLICKHOUSE_INGEST_PASSWORD,
    request_timeout: 10 * 60_000,
    log: { LoggerClass: clickHouseLogger(logger) },
    // Keeps long loads alive through proxies/load balancers that drop idle connections.
    clickhouse_settings: {
      send_progress_in_http_headers: 1,
      http_headers_progress_interval_ms: '20000',
    },
  });
  const source = billingSource(env);
  const rawStore = new LocalDiskRawStore(resolveFromWorkspace(env.RAW_STORE_DIR));
  const cache = new TenantCache(connection);

  const queue = new Queue(INGESTION_QUEUE, { connection });
  queue.on(
    'error',
    throttledErrorLog((f) => {
      logger.error(f, 'ingestion queue error');
    }),
  );
  const enqueue = (job: SyncConnectionJob) => enqueueSync(queue, job);

  const worker = new Worker(
    INGESTION_QUEUE,
    async (job) => {
      switch (job.name) {
        case SYNC_CONNECTION_JOB: {
          const payload = syncConnectionJobSchema.parse(job.data);
          return syncConnection(
            {
              repo,
              source,
              rawStore,
              loader: {
                load: (input) => loadBillingFile(ch, input),
                finalize: (slice, loadId) => finalizeLoad(ch, slice, loadId),
                discard: (slice, loadId) => discardLoad(ch, slice, loadId),
              },
              invalidateTenant: (tenantId) => cache.invalidateTenant(tenantId),
              logger,
            },
            {
              runId: payload.runId,
              attempt: job.attemptsMade + 1,
              maxAttempts: job.opts.attempts ?? 1,
            },
          );
        }
        case PLAN_INGESTION_JOB:
          return planIngestion({ repo, enqueue, logger });
        case MAINTAIN_INGESTION_JOB: {
          const recovered = await recoverRuns({ repo, enqueue });
          if (recovered.requeued + recovered.stale > 0)
            logger.info(recovered, 'ingestion runs recovered');
          return recovered;
        }
        case PURGE_CONNECTIONS_JOB:
          return purgeDeletedConnections({
            repo,
            rawStore,
            purgeAnalytics: (target) => purgeConnectionData(ch, target),
            invalidateTenant: (tenantId) => cache.invalidateTenant(tenantId),
            logger,
          });
        case REFRESH_FX_JOB:
          return refreshFxRates(env.ECB_RATES_URL, {
            latestRateDate: async () => {
              const result = await ch.query({
                query: 'SELECT toString(max(rate_date)) AS d, count() AS n FROM fx_rates',
                format: 'JSONEachRow',
              });
              const [row] = await result.json<{ d: string; n: string }>();
              return row && Number(row.n) > 0 ? row.d : null;
            },
            load: (csv) => loadEcbRates(ch, csv),
          });
        default:
          throw new Error(`Unknown ingestion job type: ${job.name}`);
      }
    },
    { connection, concurrency: 2 },
  );
  worker.on('failed', (job, error) => {
    logger.error({ jobId: job?.id, jobName: job?.name, err: errorMessage(error) }, 'job failed');
    if (job?.name !== SYNC_CONNECTION_JOB) return;
    // Only when no retry follows: last attempt used up, or BullMQ gave up on a stalled job.
    const lastAttempt = job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!lastAttempt && !/stalled/i.test(error.message)) return;
    const payload = syncConnectionJobSchema.safeParse(job.data);
    if (!payload.success) return;
    onSyncJobGaveUp(
      { repo, logger },
      { runId: payload.data.runId, reason: errorMessage(error) },
    ).catch((failure: unknown) => {
      logger.warn({ err: errorMessage(failure) }, 'could not mark an abandoned sync as failed');
    });
  });
  worker.on(
    'error',
    throttledErrorLog((f) => {
      logger.error(f, 'ingestion worker error');
    }),
  );

  const hourly = 60 * 60 * 1000;
  await startSchedules(queue, [
    {
      name: PLAN_INGESTION_JOB,
      everyMs: env.INGESTION_INTERVAL_HOURS * hourly,
      opts: { removeOnComplete: 50, removeOnFail: 200 },
    },
    {
      name: REFRESH_FX_JOB,
      everyMs: 24 * hourly,
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 20 },
    },
    {
      name: PURGE_CONNECTIONS_JOB,
      everyMs: PURGE_EVERY_MS,
      opts: { removeOnComplete: 5, removeOnFail: 100 },
    },
    {
      name: MAINTAIN_INGESTION_JOB,
      everyMs: MAINTAIN_EVERY_MS,
      opts: { removeOnComplete: 20, removeOnFail: 100 },
    },
  ]);
  logger.info(
    { queue: INGESTION_QUEUE, source: source.kind, everyHours: env.INGESTION_INTERVAL_HOURS },
    'ingestion started',
  );

  return async () => {
    await Promise.allSettled([worker.close(), queue.close()]);
    await Promise.allSettled([pool.end(), ch.close()]);
  };
}
