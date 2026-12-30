import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  billingSource,
  resolveFromWorkspace,
  type SchedulerQueue,
  startSchedules,
} from './runtime.js';

describe('billingSource', () => {
  it('uses generated data unless cloud mode is chosen', () => {
    const env = { AWS_ACCESS_MODE: 'role' as const, AZURE_PLATFORM_CLIENT_ID: undefined };
    expect(billingSource({ ...env, INGESTION_SOURCE: 'sample' }).kind).toBe('sample');
    expect(billingSource({ ...env, INGESTION_SOURCE: 'cloud' }).kind).toBe('cloud');
  });
});

describe('resolveFromWorkspace', () => {
  it('resolves relative paths from the folder holding pnpm-workspace.yaml', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ws-'));
    try {
      await writeFile(join(root, 'pnpm-workspace.yaml'), '');
      const nested = join(root, 'apps', 'worker');
      expect(resolveFromWorkspace('.data/raw', nested)).toBe(resolve(root, '.data/raw'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps absolute paths', () => {
    const absolute = resolve('/srv/raw');
    expect(resolveFromWorkspace(absolute)).toBe(absolute);
  });
});

describe('startSchedules', () => {
  function fakeQueue(existing: string[]) {
    return {
      getJobScheduler: vi.fn((id: string) =>
        Promise.resolve(existing.includes(id) ? { key: id } : undefined),
      ),
      upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
      add: vi.fn().mockResolvedValue(undefined),
    } satisfies SchedulerQueue;
  }

  // Regression: on an empty Redis the first plan and ECB download ran twice (15 Dec live check).
  it('a new scheduler runs once by itself, so no extra start-up job is added', async () => {
    const queue = fakeQueue([]);
    await startSchedules(queue, [{ name: 'plan', everyMs: 1000 }]);
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      'plan',
      { every: 1000 },
      { name: 'plan' },
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('an existing scheduler waits a full interval, so the job also runs once at start-up', async () => {
    const queue = fakeQueue(['plan']);
    await startSchedules(queue, [
      { name: 'plan', everyMs: 1000, opts: { removeOnComplete: 5 } },
      { name: 'fx', everyMs: 2000 },
    ]);
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      'plan',
      { every: 1000 },
      { name: 'plan', opts: { removeOnComplete: 5 } },
    );
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'plan',
      {},
      { jobId: 'plan-on-start', removeOnComplete: true, removeOnFail: true },
    );
  });
});
