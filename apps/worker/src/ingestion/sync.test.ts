import { Readable } from 'node:stream';
import { BillingSourceError, type BillingFile, type BillingSource } from '@finops/connectors';
import { describe, expect, it, vi } from 'vitest';
import { type RawKey, type RawStore } from './raw-store.js';
import { type IngestionRepository, type RunWithConnection } from './repository.js';
import {
  INTERNAL_FAILURE_MESSAGE,
  type Loader,
  NO_FILES_MESSAGE,
  onSyncJobGaveUp,
  syncConnection,
} from './sync.js';

const RUN = 'e0000000-0000-4000-8000-000000000001';
const now = () => new Date('2026-12-15T10:00:00Z');

function setup(
  options: {
    status?: string;
    lastSyncAt?: Date | null;
    createdAt?: Date;
    files?: (period: string) => BillingFile[];
    failLoadFor?: string;
    loadError?: Error;
    /** The connection disappears after this many existence checks. */
    deletedAfterChecks?: number;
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
      createdAt: options.createdAt ?? new Date('2026-11-01T00:00:00Z'),
    },
  };
  const repo = {
    getRun: vi.fn().mockResolvedValue(found),
    markRunning: vi.fn().mockResolvedValue(undefined),
    markRetrying: vi.fn().mockResolvedValue(undefined),
    markSucceeded: vi.fn().mockResolvedValue(undefined),
    markFailed: vi.fn().mockResolvedValue(undefined),
    markConnectionSynced: vi.fn().mockResolvedValue(undefined),
    connectionExists: vi.fn(() => {
      checks += 1;
      return Promise.resolve(checks <= (options.deletedAfterChecks ?? Infinity));
    }),
  };
  let checks = 0;
  const files =
    options.files ??
    ((period: string) => [
      {
        name: `f-${period}.csv`,
        format: 'focus-csv' as const,
        compression: 'none' as const,
        open: () => Promise.resolve(Readable.from(['x'])),
      },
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
    removeConnection: vi.fn().mockResolvedValue(undefined),
  };
  const loader: Loader = {
    load: vi.fn((input: Parameters<Loader['load']>[0]) =>
      input.billingPeriodStart === options.failLoadFor
        ? Promise.reject(options.loadError ?? new Error('Cannot parse decimal'))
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

describe('a new cost export that has not arrived yet', () => {
  const lastTry = async (options: Parameters<typeof setup>[0]) => {
    const t = setup({ files: () => [], ...options });
    await expect(syncConnection(t.deps, attempt(3))).rejects.toThrow(NO_FILES_MESSAGE);
    return t.repo.markFailed.mock.calls[0]?.[1] as string | null;
  };
  it('is no problem of the connection in the first two days, and one afterwards', async () => {
    expect(await lastTry({ createdAt: new Date('2026-12-14T00:00:00Z') })).toBeNull();
    expect(await lastTry({ createdAt: new Date('2026-12-10T00:00:00Z') })).not.toBeNull();
  });
});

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

  it('skips months without files and reports only the months it loaded', async () => {
    const t = setup({
      files: (period) =>
        period === '2026-12-01'
          ? [
              {
                name: 'f.csv',
                format: 'focus-csv',
                compression: 'none',
                open: () => Promise.resolve(Readable.from(['x'])),
              },
            ]
          : [],
    });
    const result = await syncConnection(t.deps, attempt());
    expect(result).toMatchObject({ status: 'succeeded', periods: ['2026-12-01'], rowsLoaded: 100 });
    expect(t.loader.finalize).toHaveBeenCalledTimes(1);
  });

  // Regression (30 Dec): it was shown as healthy with 0 rows, and used up the three-month backfill.
  it('fails with a plain message when there are no files at all', async () => {
    const t = setup({ files: () => [] });
    await expect(syncConnection(t.deps, attempt(3))).rejects.toThrow(NO_FILES_MESSAGE);
    expect(t.repo.markConnectionSynced).not.toHaveBeenCalled();
    expect(t.repo.markFailed).toHaveBeenCalledWith(RUN, expect.any(String), NO_FILES_MESSAGE);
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
    // The customer sees a plain message; the technical detail goes to our log only.
    expect(t.repo.markRetrying).toHaveBeenCalledWith(RUN, INTERNAL_FAILURE_MESSAGE);
    expect(t.deps.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'Cannot parse decimal' }),
      'connection sync failed',
    );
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
      INTERNAL_FAILURE_MESSAGE,
    );
  });

  it('never shows raw infrastructure errors such as ECONNREFUSED to the customer', async () => {
    const refused = Object.assign(new Error(''), { code: 'ECONNREFUSED' });
    const t = setup({ failLoadFor: '2026-10-01', loadError: refused });
    await expect(syncConnection(t.deps, attempt(3))).rejects.toBe(refused);
    const shown: unknown = vi.mocked(t.repo.markFailed).mock.calls[0]?.[2];
    expect(shown).toBe(INTERNAL_FAILURE_MESSAGE);
    expect(shown).not.toMatch(/ECONN|ClickHouse|socket/i);
  });

  it("shows the source's own plain message when the customer can fix it", async () => {
    const t = setup({
      failLoadFor: '2026-10-01',
      loadError: new BillingSourceError('CloudOpt cannot read the export bucket acme-cur.'),
    });
    await expect(syncConnection(t.deps, attempt(3))).rejects.toThrow();
    expect(t.repo.markFailed).toHaveBeenCalledWith(
      RUN,
      'c0000000-0000-4000-8000-0000000000a1',
      'CloudOpt cannot read the export bucket acme-cur.',
    );
  });

  // Regression: a connection deleted mid-sync kept receiving data (found in the live check, 15 Dec).
  it('a connection deleted during the sync: discards the load and stops without retrying', async () => {
    const t = setup({ deletedAfterChecks: 1 }); // first month finalised, then the connection is gone
    expect(await syncConnection(t.deps, attempt())).toEqual({
      status: 'cancelled',
      reason: 'connection deleted',
    });
    expect(t.loader.finalize).toHaveBeenCalledTimes(1);
    expect(t.loader.discard).toHaveBeenCalledTimes(1);
    expect(t.source.listFiles).toHaveBeenCalledTimes(2); // stopped at the second month
    expect(t.repo.markSucceeded).not.toHaveBeenCalled();
    expect(t.repo.markRetrying).not.toHaveBeenCalled();
    expect(t.repo.markFailed).not.toHaveBeenCalled();
    expect(t.repo.markConnectionSynced).not.toHaveBeenCalled();
  });
});

describe('onSyncJobGaveUp', () => {
  // Regression: jobs failed as "stalled" (worker restarting mid-sync) left runs `running` (15 Dec).
  it('fails a run the queue gave up on, with the plain message', async () => {
    const repo = { failRunIfActive: vi.fn().mockResolvedValue(true) };
    const logger = { warn: vi.fn() };
    await onSyncJobGaveUp(
      { repo, logger },
      { runId: RUN, reason: 'job stalled more than allowable limit' },
    );
    expect(repo.failRunIfActive).toHaveBeenCalledWith(RUN, INTERNAL_FAILURE_MESSAGE);
    expect(logger.warn).toHaveBeenCalledWith(
      { runId: RUN, err: 'job stalled more than allowable limit' },
      'sync abandoned by the queue',
    );
  });

  it('is silent when the run had already finished', async () => {
    const repo = { failRunIfActive: vi.fn().mockResolvedValue(false) };
    const logger = { warn: vi.fn() };
    await onSyncJobGaveUp({ repo, logger }, { runId: RUN, reason: 'x' });
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
