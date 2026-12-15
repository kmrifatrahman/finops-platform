import { type ApiEnv, throttledErrorLog } from '@finops/config';
import {
  INGESTION_QUEUE,
  SYNC_CONNECTION_JOB,
  SYNC_JOB_ATTEMPTS,
  SYNC_JOB_BACKOFF_MS,
  type SyncConnectionJob,
} from '@finops/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { API_ENV } from '../../infra/tokens.js';

/** Producer side of the worker's ingestion queue. The job id is the run id, so adds never duplicate. */
@Injectable()
export class SyncQueue implements OnApplicationShutdown {
  private readonly connection: Redis;
  private readonly queue: Queue;

  constructor(@Inject(API_ENV) env: ApiEnv) {
    // Own connection: BullMQ needs maxRetriesPerRequest null; lazy so the API starts without Redis.
    this.connection = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: null,
      connectTimeout: 2_000,
    });
    this.queue = new Queue(INGESTION_QUEUE, { connection: this.connection });
    // Without listeners ioredis prints a stack trace per reconnect attempt while Redis is down.
    const log = throttledErrorLog(({ err, suppressed }) => {
      new Logger(SyncQueue.name).warn(
        `Job queue unavailable: ${err}${suppressed ? ` (${String(suppressed)} more)` : ''}`,
      );
    });
    this.connection.on('error', log);
    this.queue.on('error', log);
  }

  async enqueue(job: SyncConnectionJob): Promise<void> {
    await this.queue.add(SYNC_CONNECTION_JOB, job, {
      jobId: job.runId,
      attempts: SYNC_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: SYNC_JOB_BACKOFF_MS },
      removeOnComplete: 500,
      removeOnFail: 1000,
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}
