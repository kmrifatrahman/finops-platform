import { describe, expect, it, vi } from 'vitest';
import { planIngestion } from './plan.js';
import { type IngestionRepository } from './repository.js';

describe('planIngestion', () => {
  it('abandons stuck runs, re-enqueues waiting runs and queues connections without an active run', async () => {
    const repo = {
      failStaleRuns: vi.fn().mockResolvedValue(1),
      queuedRuns: vi
        .fn()
        .mockResolvedValue([{ id: 'r-old', tenantId: 't1', connectionId: 'c-busy' }]),
      activeConnections: vi.fn().mockResolvedValue([
        { id: 'c-busy', tenantId: 't1' },
        { id: 'c-free', tenantId: 't2' },
      ]),
      createScheduledRun: vi.fn((c: { id: string }) =>
        Promise.resolve(c.id === 'c-free' ? 'r-new' : null),
      ),
    };
    const enqueue = vi.fn().mockResolvedValue(undefined);
    const now = new Date('2026-12-15T10:00:00Z');
    const result = await planIngestion({
      repo: repo as unknown as IngestionRepository,
      enqueue,
      logger: { info: vi.fn() },
      now: () => now,
    });
    expect(result).toEqual({ queued: 1, stale: 1 });
    expect(repo.failStaleRuns).toHaveBeenCalledWith(new Date('2026-12-15T08:00:00Z'));
    expect(repo.queuedRuns).toHaveBeenCalledWith(new Date('2026-12-15T09:58:00Z'));
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenNthCalledWith(1, {
      runId: 'r-old',
      tenantId: 't1',
      connectionId: 'c-busy',
    });
    expect(enqueue).toHaveBeenNthCalledWith(2, {
      runId: 'r-new',
      tenantId: 't2',
      connectionId: 'c-free',
    });
  });
});
