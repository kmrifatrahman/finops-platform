import { loadEnv, throttledErrorLog, workerEnvSchema } from '@finops/config';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { startChecking } from './checking/runtime.js';
import { HEARTBEAT_JOB, processHeartbeat, scheduleHeartbeat, SYSTEM_QUEUE } from './heartbeat.js';
import { errorMessage } from './error-message.js';
import { startIngestion } from './ingestion/runtime.js';
import { shutdownTelemetry } from './otel.js';
import { startScanning } from './scanning/runtime.js';

const env = loadEnv(workerEnvSchema);
const logger = pino({ level: env.LOG_LEVEL, base: { service: 'finops-worker' } });

// BullMQ workers need maxRetriesPerRequest: null so blocking commands wait out reconnects.
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
connection.on(
  'error',
  throttledErrorLog((f) => {
    logger.warn(f, 'redis error');
  }),
);

const queue = new Queue(SYSTEM_QUEUE, { connection });
queue.on(
  'error',
  throttledErrorLog((f) => {
    logger.error(f, 'queue error');
  }),
);

const worker = new Worker(
  SYSTEM_QUEUE,
  async (job) => {
    switch (job.name) {
      case HEARTBEAT_JOB:
        return processHeartbeat(job.id, {
          redis: connection,
          logger,
          intervalMs: env.WORKER_HEARTBEAT_INTERVAL_MS,
        });
      default:
        throw new Error(`Unknown job type: ${job.name}`);
    }
  },
  { connection, concurrency: 1 },
);
worker.on('failed', (job, error) => {
  logger.error({ jobId: job?.id, jobName: job?.name, err: errorMessage(error) }, 'job failed');
});
worker.on(
  'error',
  throttledErrorLog((f) => {
    logger.error(f, 'worker error');
  }),
);

const stopIngestion = await startIngestion(env, connection, logger);
const stopScanning = await startScanning(env, connection, logger);
const stopChecking = await startChecking(env, connection, logger);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    void Promise.allSettled([
      worker.close(),
      queue.close(),
      stopIngestion(),
      stopScanning(),
      stopChecking(),
    ])
      .then(() => {
        connection.disconnect();
        return shutdownTelemetry();
      })
      .finally(() => process.exit(0));
  });
}

await scheduleHeartbeat(queue, env.WORKER_HEARTBEAT_INTERVAL_MS);
logger.info(
  { queue: SYSTEM_QUEUE, heartbeatEveryMs: env.WORKER_HEARTBEAT_INTERVAL_MS },
  'worker started',
);
