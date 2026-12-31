import { type ApiEnv } from '@finops/config';
import {
  SCAN_CONNECTION_JOB,
  SCAN_JOB_ATTEMPTS,
  SCAN_JOB_BACKOFF_MS,
  SCAN_QUEUE,
  type ScanConnectionJob,
} from '@finops/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { JobProducer } from '../../infra/job-producer.js';
import { API_ENV } from '../../infra/tokens.js';

/** Producer side of the worker's scan queue. The job id is the run id, so adds never duplicate. */
@Injectable()
export class ScanQueue extends JobProducer {
  constructor(@Inject(API_ENV) env: ApiEnv) {
    super(env.REDIS_URL, SCAN_QUEUE);
  }

  async enqueue(job: ScanConnectionJob): Promise<void> {
    await this.add(SCAN_CONNECTION_JOB, job, {
      jobId: job.runId,
      attempts: SCAN_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: SCAN_JOB_BACKOFF_MS },
      removeOnComplete: 200,
      removeOnFail: 500,
    });
  }
}
