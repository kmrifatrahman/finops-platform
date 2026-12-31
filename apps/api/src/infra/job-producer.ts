import { throttledErrorLog } from '@finops/config';
import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { type JobsOptions, Queue } from 'bullmq';
import { Redis } from 'ioredis';

/** The sending side of one of the worker's BullMQ queues. The API never processes jobs itself. */
export abstract class JobProducer implements OnApplicationShutdown {
  private readonly connection: Redis;
  private readonly queue: Queue;

  protected constructor(redisUrl: string, queueName: string) {
    // Own connection: BullMQ needs maxRetriesPerRequest null; lazy so the API starts without Redis.
    this.connection = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: null,
      connectTimeout: 2_000,
    });
    this.queue = new Queue(queueName, { connection: this.connection });
    // Without listeners ioredis prints a stack trace per reconnect attempt while Redis is down.
    const log = throttledErrorLog(({ err, suppressed }) => {
      new Logger(this.constructor.name).warn(
        `Job queue unavailable: ${err}${suppressed ? ` (${String(suppressed)} more)` : ''}`,
      );
    });
    this.connection.on('error', log);
    this.queue.on('error', log);
  }

  protected async add(name: string, data: object, options: JobsOptions): Promise<void> {
    await this.queue.add(name, data, options);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}
