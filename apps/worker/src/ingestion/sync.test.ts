import { Readable } from 'node:stream';
import { type BillingFile, type BillingSource } from '@finops/connectors';
import { describe, expect, it, vi } from 'vitest';
import { type RawKey, type RawStore } from './raw-store.js';
import { type IngestionRepository, type RunWithConnection } from './repository.js';
import { type Loader, syncConnection } from './sync.js';

const RUN = 'e0000000-0000-4000-8000-000000000001';
const now = () => new Date('2026-12-15T10:00:00Z');

function setup(
  options: {
    status?: string;
    lastSyncAt?: Date | null;
    files?: (period: string) => BillingFile[];
    failLoadFor?: string;
  } = {},
) {
  const found: RunWithConnection = {
    run: { id: RUN, status: options.status ?? 'queued', attempts: 0 },
    connection: {
      id: 'c0000000-0000-4000-8000-0000000000a1',
      tenantId: 'a0000000-0000-4000-8000-00000000000a',
      provider: 'aws',
      config: {},
      externalId: 'ext',
      lastSyncAt: options.lastSyncAt === undefined ? null : options.lastSyncAt,
    },
  };
  const repo = {
    getRun: vi.fn().mockResolvedValue(found),
    markRunning: vi.fn().mockResolvedValue(undefined),
    markRetrying: vi.fn().mockResolvedValue(undefined),
    markSucceeded: vi.fn().mockResolvedValue(undefined),
    markFailed: vi.fn().mockResolvedValue(undefined),
    markConnectionSynced: vi.fn().mockResolvedValue(undefined),
  };
  const files =
    options.files ??
    ((period: string) => [
      { name: `f-${period}.csv`, format: 'focus-csv' as const, open: () => Readable.from(['x']) },
    ]);
  const source: BillingSource = {
    kind: 'sample',
    listFiles: vi.fn((_c, period: string) => Promise.resolve(files(period))),
  };
  const stored = new Map<string, RawKey>();
  const rawStore: RawStore = {
    put: vi.fn((key: RawKey) => {
      stored.set(key.fileName, key);
      return Promise.resolve();
    }),
    open: vi.fn(() => Readable.from(['raw'])),
  };
  const loader: Loader = {
    load: vi.fn((input: Parameters<Loader['load']>[0]) =>
      input.billingPeriodStart === options.failLoadFor
        ? Promise.reject(new Error('Cannot parse decimal'))
        : Promise.resolve(),
    ),
    finalize: vi.fn().mockResolvedValue(100),
    discard: vi.fn().mockResolvedValue(undefined),
  };
  const invalidateTenant = vi.fn().mockResolvedValue(undefined);
  const deps = {
    repo: repo as unknown as IngestionRepository,
    source,
    rawStore,
    loader,
    invalidateTenant,
    logger: { info: vi.fn(), warn: vi.fn() },
    now,
  };
  return { deps, repo, source, rawStore, loader, invalidateTenant, stored };
}

const attempt = (n = 1) => ({ runId: RUN, attempt: n, maxAttempts: 3 });

describe('syncConnection', () => {
  it('first sync: backfills three months, keeps raw copies, loads and finalises each', async () => {
    const t = setup();
    const result = await syncConnection(t.deps, attempt());
    expect(result).toEqual({
      status: 'succeeded',
      periods: ['2026-10-01', '2026-11-01', '2026-12-01'],
      rowsLoaded: 300,
    });
    expect(t.repo.markRunning).toHaveBeenCalledWith(RUN, 'sample');
    expect(t.rawStore.put).toHaveBeenCalledTimes(3);
    // the loader reads the stored raw copy, not the source stream
    expect(t.rawStore.open).toHaveBeenCalledTimes(3);
    const loadIds = vi.mocked(t.loader.finalize).mock.calls.map(([, id]) => id);
    expect(new Set(loadIds).size).toBe(3); // a fresh load id per month
    expect(t.repo.markSucceeded).toHaveBeenCalledWith(
      RUN,
      result.status === 'succeeded' ? result.periods : [],
      300,
    );
    expect(t.repo.markConnectionSynced).toHaveBeenCalled();
    expect(t.invalidateTenant).toHaveBeenCalledWith('a0000000-0000-4000-8000-00000000000a');
  });

  it('later syncs reload only the current and previous month', async () => {
    const t = setup({ lastSyncAt: new Date('2026-12-14T00:00:00Z') });
    const result = await syncConnection(t.deps, attempt());
    expect(result).toMatchObject({ periods: ['2026-11-01', '2026-12-01'] });
  });

  it('skips months without files', async () => {
    const t = setup({ files: () => [] });
    const result = await syncConnection(t.deps, attempt());
    expect(result).toMatchObject({ status: 'succeeded', rowsLoaded: 0 });
    expect(t.loader.finalize).not.toHaveBeenCalled();
  });

  it('does nothing for a run that already finished', async () => {
    const t = setup({ status: 'succeeded' });
    expect(await syncConnection(t.deps, attempt())).toEqual({
      status: 'skipped',
      reason: 'run already succeeded',
    });
    expect(t.repo.markRunning).not.toHaveBeenCalled();
  });

  it('on failure discards the partial load, keeps cache, and marks the run for retry', async () => {
    const t = setup({ failLoadFor: '2026-11-01' });
    await expect(syncConnection(t.deps, attempt(1))).rejects.toThrow('Cannot parse decimal');
    expect(t.loader.discard).toHaveBeenCalledTimes(1);
    expect(t.repo.markRetrying).toHaveBeenCalledWith(RUN, 'Cannot parse decimal');
    expect(t.repo.markFailed).not.toHaveBeenCalled();
    expect(t.repo.markSucceeded).not.toHaveBeenCalled();
    expect(t.invalidateTenant).not.toHaveBeenCalled();
  });

  it('the last attempt marks the run and the connection as failed', async () => {
    const t = setup({ failLoadFor: '2026-11-01' });
    await expect(syncConnection(t.deps, attempt(3))).rejects.toThrow();
    expect(t.repo.markFailed).toHaveBeenCalledWith(
      RUN,
      'c0000000-0000-4000-8000-0000000000a1',
      'Cannot parse decimal',
    );
  });
});
