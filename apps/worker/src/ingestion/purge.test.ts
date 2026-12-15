import { describe, expect, it, vi } from 'vitest';
import { purgeDeletedConnections } from './purge.js';

const T = 'a0000000-0000-4000-8000-00000000000a';

function setup(failFor?: string) {
  const repo = {
    pendingPurges: vi.fn().mockResolvedValue([
      { connectionId: 'c1', tenantId: T },
      { connectionId: 'c2', tenantId: T },
    ]),
    markPurged: vi.fn().mockResolvedValue(undefined),
  };
  const rawStore = { removeConnection: vi.fn().mockResolvedValue(undefined) };
  const purgeAnalytics = vi.fn((target: { connectionId: string }) =>
    target.connectionId === failFor ? Promise.reject(new Error('timeout')) : Promise.resolve(),
  );
  const invalidateTenant = vi.fn().mockResolvedValue(undefined);
  const logger = { info: vi.fn(), warn: vi.fn() };
  const deps = { repo, rawStore, purgeAnalytics, invalidateTenant, logger };
  return { deps, repo, rawStore, purgeAnalytics, invalidateTenant, logger };
}

describe('purgeDeletedConnections', () => {
  // Regression: deleting a connection left its cost data and raw files behind (15 Dec).
  it('removes cost rows and raw files, clears the cache, then marks the purge done', async () => {
    const t = setup();
    expect(await purgeDeletedConnections(t.deps)).toEqual({ purged: 2, failed: 0 });
    expect(t.purgeAnalytics).toHaveBeenCalledWith({ connectionId: 'c1', tenantId: T });
    expect(t.rawStore.removeConnection).toHaveBeenCalledWith({ connectionId: 'c2', tenantId: T });
    expect(t.invalidateTenant).toHaveBeenCalledWith(T);
    expect(t.repo.markPurged).toHaveBeenCalledWith('c1');
    expect(t.repo.markPurged).toHaveBeenCalledWith('c2');
  });

  it('a failure leaves that purge pending for the next run and carries on with the rest', async () => {
    const t = setup('c1');
    expect(await purgeDeletedConnections(t.deps)).toEqual({ purged: 1, failed: 1 });
    expect(t.repo.markPurged).not.toHaveBeenCalledWith('c1');
    expect(t.rawStore.removeConnection).not.toHaveBeenCalledWith({
      connectionId: 'c1',
      tenantId: T,
    });
    expect(t.repo.markPurged).toHaveBeenCalledWith('c2');
  });

  it('is quiet when there is nothing to purge', async () => {
    const t = setup();
    t.repo.pendingPurges.mockResolvedValue([]);
    await purgeDeletedConnections(t.deps);
    expect(t.logger.info).not.toHaveBeenCalled();
  });
});
