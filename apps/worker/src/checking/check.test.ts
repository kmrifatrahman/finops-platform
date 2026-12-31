import { buildLoadQuery } from '@finops/analytics';
import { AWS_FOCUS_COLUMNS } from '@finops/connectors';
import { type ConnectionCheckItem } from '@finops/contracts';
import { describe, expect, it, vi } from 'vitest';
import { CHECK_FAILED_MESSAGE, checkConnection, type CheckTarget, conclude } from './check.js';

const items = (
  access: ConnectionCheckItem['status'],
  bills: ConnectionCheckItem['status'],
  settings: ConnectionCheckItem['status'],
): ConnectionCheckItem[] =>
  Object.entries({ access, bills, settings }).map(([id, status]) => ({
    id: id as ConnectionCheckItem['id'],
    status,
    message: `${id} ${status}`,
    missing: [],
  }));
const pending = { status: 'pending' as const, lastSyncAt: null };
const healthy = { status: 'healthy' as const, lastSyncAt: new Date() };

describe('conclude', () => {
  it('keeps waiting while the customer has not deployed the role', () => {
    expect(conclude(pending, items('failed', 'skipped', 'skipped'))).toEqual({
      connection: null,
      scan: false,
      sync: false,
    });
  });
  it('starts the scan at once and the sync when there are bills', () => {
    const ok = { status: 'healthy', lastError: null };
    expect(conclude(pending, items('passed', 'waiting', 'warning'))).toEqual({
      connection: ok,
      scan: true,
      sync: false,
    });
    expect(conclude(pending, items('passed', 'passed', 'passed'))).toEqual({
      connection: ok,
      scan: true,
      sync: true,
    });
    expect(conclude(healthy, items('passed', 'passed', 'passed'))).toEqual({
      connection: ok,
      scan: false,
      sync: false,
    });
  });
  it('reports a problem, but still scans what it can', () => {
    expect(conclude(pending, items('passed', 'failed', 'passed'))).toEqual({
      connection: { status: 'error', lastError: 'bills failed' },
      scan: true,
      sync: false,
    });
    expect(conclude(healthy, items('failed', 'skipped', 'skipped')).connection).toEqual({
      status: 'error',
      lastError: 'access failed',
    });
  });
});

describe('checkConnection', () => {
  const setup = (
    check: () => Promise<ConnectionCheckItem[]>,
    target: Partial<CheckTarget> = {},
  ) => {
    const connection = { id: 'c1', tenantId: 't1', provider: 'aws' as const, config: {}, externalId: 'x' }; // prettier-ignore
    const repo = {
      get: vi.fn().mockResolvedValue({ connection, ...pending, checkStatus: 'queued', ...target }),
      markRunning: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue(undefined),
    };
    const deps = {
      repo,
      checker: { kind: 'cloud' as const, check },
      startScan: vi.fn().mockResolvedValue(undefined),
      startSync: vi.fn().mockResolvedValue(undefined),
      logger: { info: vi.fn(), warn: vi.fn() },
    };
    const run = (attempt = 1) =>
      checkConnection(deps, { connectionId: 'c1', attempt, maxAttempts: 2 });
    return { deps, repo, run };
  };

  it('stores the result before it starts the scan and the sync', async () => {
    const t = setup(() => Promise.resolve(items('passed', 'passed', 'passed')));
    expect(await t.run()).toEqual({ status: 'done' });
    expect(t.deps.startScan).toHaveBeenCalledOnce();
    expect(t.deps.startSync).toHaveBeenCalledOnce();
    expect(t.repo.finish.mock.invocationCallOrder[0]).toBeLessThan(
      t.deps.startScan.mock.invocationCallOrder[0] ?? 0,
    );
  });
  it('does not blame the connection for a problem on our side', async () => {
    const t = setup(() => Promise.reject(new Error('secret detail')));
    await expect(t.run(1)).rejects.toThrow();
    expect(t.repo.finish).not.toHaveBeenCalled(); // the queue tries again
    await expect(t.run(2)).rejects.toThrow();
    expect(t.repo.finish.mock.calls[0]?.[1]).toEqual({
      items: [],
      error: CHECK_FAILED_MESSAGE,
      connection: null,
    });
  });
  it('skips a check that is already done', async () => {
    const t = setup(() => Promise.reject(new Error('never')), { checkStatus: 'done' });
    expect(await t.run()).toEqual({ status: 'skipped' });
  });
});

it('the export our template creates has exactly the columns the loader reads', () => {
  const [, structure = ''] = /input\('([^']+)'\)/.exec(buildLoadQuery('focus-csv')) ?? [];
  const read = [...structure.matchAll(/`(\w+)`/g)].map((m) => m[1]).sort();
  expect(read).toEqual([...AWS_FOCUS_COLUMNS].sort());
});
