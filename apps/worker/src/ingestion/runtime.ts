import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createClient } from '@clickhouse/client';
import {
  discardLoad,
  finalizeLoad,
  loadBillingFile,
  loadEcbRates,
  TenantCache,
} from '@finops/analytics';
import { type WorkerEnv } from '@finops/config';
import { type BillingSource, createSampleSource } from '@finops/connectors';
import {
  INGESTION_QUEUE,
  SYNC_CONNECTION_JOB,
  SYNC_JOB_ATTEMPTS,
  SYNC_JOB_BACKOFF_MS,
  syncConnectionJobSchema,
  type SyncConnectionJob,
} from '@finops/contracts';
import { createDb } from '@finops/db';
import { Queue, Worker } from 'bullmq';
import { type Redis } from 'ioredis';
import pg from 'pg';
import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';
import { refreshFxRates } from './fx.js';
import { planIngestion } from './plan.js';
import { LocalDiskRawStore } from './raw-store.js';
import { createIngestionRepository } from './repository.js';
import { syncConnection } from './sync.js';

export const PLAN_INGESTION_JOB = 'plan-ingestion';
export const REFRESH_FX_JOB = 'refresh-fx-rates';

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

function billingSource(kind: WorkerEnv['INGESTION_SOURCE']): BillingSource {
  if (kind === 'sample') return createSampleSource();
  throw new Error(
    'INGESTION_SOURCE=cloud is not available yet: the AWS, Azure and GCP readers arrive in Phase 2 Step 3.',
  );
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
    // Keeps long loads alive through proxies/load balancers that drop idle connections.
    clickhouse_settings: {
      send_progress_in_http_headers: 1,
      http_headers_progress_interval_ms: '20000',
    },
  });
  const source = billingSource(env.INGESTION_SOURCE);
  const rawStore = new LocalDiskRawStore(resolveFromWorkspace(env.RAW_STORE_DIR));
  const cache = new TenantCache(connection);

  const queue = new Queue(INGESTION_QUEUE, { connection });
  queue.on('error', (error) => {
    logger.error({ err: errorMessage(error) }, 'ingestion queue error');
  });
  const enqueue = async (job: SyncConnectionJob) => {
    await queue.add(SYNC_CONNECTION_JOB, job, {
      jobId: job.runId,
      attempts: SYNC_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: SYNC_JOB_BACKOFF_MS },
      removeOnComplete: 500,
      removeOnFail: 1000,
    });
  };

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
  });
  worker.on('error', (error) => {
    logger.error({ err: errorMessage(error) }, 'ingestion worker error');
  });

  const hourly = 60 * 60 * 1000;
  await queue.upsertJobScheduler(
    PLAN_INGESTION_JOB,
    { every: env.INGESTION_INTERVAL_HOURS * hourly },
    { name: PLAN_INGESTION_JOB, opts: { removeOnComplete: 50, removeOnFail: 200 } },
  );
  await queue.upsertJobScheduler(
    REFRESH_FX_JOB,
    { every: 24 * hourly },
    {
      name: REFRESH_FX_JOB,
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 20 },
    },
  );
  // Schedulers first fire after one interval; also plan and refresh rates once at start-up. Safe to
  // repeat: a connection never gets a second active run, and reloading rates is idempotent.
  for (const name of [PLAN_INGESTION_JOB, REFRESH_FX_JOB]) {
    await queue.add(
      name,
      {},
      { jobId: `${name}-on-start`, removeOnComplete: true, removeOnFail: true },
    );
  }
  logger.info(
    { queue: INGESTION_QUEUE, source: source.kind, everyHours: env.INGESTION_INTERVAL_HOURS },
    'ingestion started',
  );

  return async () => {
    await Promise.allSettled([worker.close(), queue.close()]);
    await Promise.allSettled([pool.end(), ch.close()]);
  };
}
