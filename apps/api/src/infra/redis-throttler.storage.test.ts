import { type Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

const fakeRedis = (evalImpl: (...args: unknown[]) => Promise<unknown>): Redis =>
  ({ eval: vi.fn(evalImpl) }) as unknown as Redis;

describe('RedisThrottlerStorage', () => {
  it('maps the script result to a throttler record in seconds', async () => {
    const redis = fakeRedis(() => Promise.resolve([4, 59_200, 0, 0]));
    const storage = new RedisThrottlerStorage(redis);
    await expect(storage.increment('abc', 60_000, 10, 60_000, 'default')).resolves.toEqual({
      totalHits: 4,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      2,
      'ratelimit:default:abc:hits',
      'ratelimit:default:abc:block',
      60_000,
      10,
      60_000,
    );
  });

  it('reports a blocked client', async () => {
    const storage = new RedisThrottlerStorage(
      fakeRedis(() => Promise.resolve([11, 30_000, 1, 60_000])),
    );
    const record = await storage.increment('abc', 60_000, 10, 60_000, 'default');
    expect(record.isBlocked).toBe(true);
    expect(record.timeToBlockExpire).toBe(60);
  });

  it('fails open when Redis is unavailable', async () => {
    const storage = new RedisThrottlerStorage(
      fakeRedis(() => Promise.reject(new Error('ECONNREFUSED'))),
    );
    const record = await storage.increment('abc', 60_000, 10, 60_000, 'default');
    expect(record).toMatchObject({ isBlocked: false, totalHits: 0 });
  });
});
