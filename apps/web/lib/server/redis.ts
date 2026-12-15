import { throttledErrorLog } from '@finops/config';
import { Redis } from 'ioredis';
import { webEnv } from './env';

const globalForRedis = globalThis as unknown as { finopsWebRedis?: Redis };

/** One connection per server process (kept across dev hot reloads). */
export function redis(): Redis {
  if (!globalForRedis.finopsWebRedis) {
    const client = new Redis(webEnv().REDIS_URL, {
      maxRetriesPerRequest: 2,
      enableOfflineQueue: true,
    });
    // Without a listener ioredis prints a stack trace per reconnect attempt while Redis is down.
    client.on(
      'error',
      throttledErrorLog(({ err, suppressed }) => {
        // One JSON line on stderr, like the API and worker logs (the web app has no logger yet).
        process.stderr.write(
          `${JSON.stringify({ level: 'warn', msg: 'redis error', err, ...(suppressed ? { suppressed } : {}) })}\n`,
        );
      }),
    );
    globalForRedis.finopsWebRedis = client;
  }
  return globalForRedis.finopsWebRedis;
}
