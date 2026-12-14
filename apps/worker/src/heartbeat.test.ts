import { describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_JOB, HEARTBEAT_KEY, processHeartbeat, scheduleHeartbeat } from './heartbeat.js';

describe('heartbeat', () => {
  it('stores the heartbeat time with a TTL of three intervals', async () => {
    const redis = { set: vi.fn().mockResolvedValue('OK') };
    const logger = { info: vi.fn() };
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    const result = await processHeartbeat('42', { redis, logger, intervalMs: 30_000, now });

    expect(result).toEqual({ at: '2026-12-14T10:00:00.000Z' });
    expect(redis.set).toHaveBeenCalledWith(HEARTBEAT_KEY, '2026-12-14T10:00:00.000Z', 'PX', 90_000);
    expect(logger.info).toHaveBeenCalledOnce();
  });

  it('upserts a single repeatable heartbeat job', async () => {
    const queue = { upsertJobScheduler: vi.fn().mockResolvedValue(undefined) };
    await scheduleHeartbeat(queue, 30_000);
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      HEARTBEAT_JOB,
      { every: 30_000 },
      expect.objectContaining({ name: HEARTBEAT_JOB }),
    );
  });
});
