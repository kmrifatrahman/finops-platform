import { type ApiEnv } from '@finops/config';
import {
  INGESTION_QUEUE,
  SYNC_CONNECTION_JOB,
  SYNC_JOB_ATTEMPTS,
  SYNC_JOB_BACKOFF_MS,
  type SyncConnectionJob,
} from '@finops/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { JobProducer } from '../../infra/job-producer.js';
import { API_ENV } from '../../infra/tokens.js';

/** Producer side of the worker's ingestion queue. The job id is the run id, so adds never duplicate. */
@Injectable()
export class SyncQueue extends JobProducer {
  constructor(@Inject(API_ENV) env: ApiEnv) {
    super(env.REDIS_URL, INGESTION_QUEUE);
  }

  async enqueue(job: SyncConnectionJob): Promise<void> {
    await this.add(SYNC_CONNECTION_JOB, job, {
      jobId: job.runId,
      attempts: SYNC_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: SYNC_JOB_BACKOFF_MS },
      removeOnComplete: 500,
      removeOnFail: 1000,
    });
  }
}
