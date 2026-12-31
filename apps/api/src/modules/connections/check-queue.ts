import { type ApiEnv } from '@finops/config';
import { CHECK_CONNECTION_JOB, CHECK_QUEUE, type CheckConnectionJob } from '@finops/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { JobProducer } from '../../infra/job-producer.js';
import { API_ENV } from '../../infra/tokens.js';

/** Producer side of the worker's queue for connection checks. */
@Injectable()
export class CheckQueue extends JobProducer {
  constructor(@Inject(API_ENV) env: ApiEnv) {
    super(env.REDIS_URL, CHECK_QUEUE);
  }

  async enqueue(job: CheckConnectionJob): Promise<void> {
    await this.add(CHECK_CONNECTION_JOB, job, {
      attempts: 2,
      backoff: { type: 'fixed', delay: 3_000 },
      removeOnComplete: true,
      removeOnFail: 100,
    });
  }
}
