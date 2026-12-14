import { Redis } from 'ioredis';
import { webEnv } from './env';

const globalForRedis = globalThis as unknown as { finopsWebRedis?: Redis };

/** One connection per server process (kept across dev hot reloads). */
export function redis(): Redis {
  globalForRedis.finopsWebRedis ??= new Redis(webEnv().REDIS_URL, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: true,
  });
  return globalForRedis.finopsWebRedis;
}
