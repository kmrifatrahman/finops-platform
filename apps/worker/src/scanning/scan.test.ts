import { BillingSourceError, createSampleInventorySource } from '@finops/connectors';
import { describe, expect, it, vi } from 'vitest';
import { billedCosts } from './costs.js';
import { planScans } from './runtime.js';
import { groupGaps, SCAN_FAILED_MESSAGE, scanConnection, type ScanDeps } from './scan.js';
import { isFixed, type KnownRecommendation, whenFoundAgain } from './status.js';

const NOW = new Date('2026-12-31T10:00:00Z');
const RUN = 'e0000000-0000-4000-8000-000000000001';
const connection = {
  id: 'c0000000-0000-4000-8000-0000000000a1',
  tenantId: 'a0000000-0000-4000-8000-00000000000a',
  provider: 'aws' as const,
  config: {
    accountId: '123456789012',
    roleName: 'CloudOptReadOnly',
    exportBucket: 'acme-cost-exports',
    exportPrefix: 'cloudopt/focus',
    exportRegion: 'us-east-1',
  },
  externalId: 'ext',
};

function setup(over: Partial<ScanDeps> = {}, status = 'queued') {
  const repo = {
    getRun: vi.fn().mockResolvedValue({ status, connection }),
    markRunning: vi.fn().mockResolvedValue(undefined),
    markRetrying: vi.fn().mockResolvedValue(undefined),
    markFailed: vi.fn().mockResolvedValue(undefined),
    complete: vi.fn().mockResolvedValue(true),
  };
  const deps: ScanDeps = {
    repo,
    source: createSampleInventorySource(),
    costs: vi.fn().mockResolvedValue(null),
    logger: { info: vi.fn(), warn: vi.fn() },
    now: () => NOW,
    ...over,
  };
  const scan = (attempt = 1) => scanConnection(deps, { runId: RUN, attempt, maxAttempts: 2 });
  return { repo, deps, scan };
}

describe('scanConnection', () => {
  it('stores what the rules find, with the size of the scan', async () => {
    const { repo, scan } = setup();
    const result = await scan();
    expect(result.status).toBe('succeeded');
    expect(result.findings).toBeGreaterThan(5);
    expect(repo.markRunning).toHaveBeenCalledWith(RUN, 'sample');
    const [, , evaluation, summary] = repo.complete.mock.calls[0] as [
      unknown,
      unknown,
      { findings: { key: string }[] },
      Record<string, unknown>,
    ];
    expect(evaluation.findings.map((f) => f.key)).toContain('ec2-idle:i-0aaa000000000001');
    expect(summary).toMatchObject({ regionsScanned: 1, resourcesScanned: 9, gaps: [] });
  });

  const failing = (error: Error) => ({
    source: { kind: 'cloud' as const, read: () => Promise.reject(error) },
  });

  it('retries first, then fails with a plain message and no internal detail', async () => {
    const { repo, scan } = setup(failing(new Error('connect ECONNREFUSED 10.0.0.1')));
    await expect(scan(1)).rejects.toThrow();
    expect(repo.markRetrying).toHaveBeenCalledWith(RUN, SCAN_FAILED_MESSAGE);
    await expect(scan(2)).rejects.toThrow();
    expect(repo.markFailed).toHaveBeenCalledWith(RUN, SCAN_FAILED_MESSAGE);
    expect(repo.complete).not.toHaveBeenCalled();
  });

  it('shows problems the customer can fix', async () => {
    const { repo, scan } = setup(failing(new BillingSourceError('Deploy the template.')));
    await expect(scan(2)).rejects.toThrow();
    expect(repo.markFailed).toHaveBeenCalledWith(RUN, 'Deploy the template.');
  });

  it('skips finished runs, and stops quietly when the connection was deleted', async () => {
    expect((await setup({}, 'succeeded').scan()).status).toBe('skipped');
    const { repo, scan } = setup();
    repo.complete.mockResolvedValue(false);
    expect((await scan()).status).toBe('cancelled');
  });
});

describe('status after a scan', () => {
  const known = (over: Partial<KnownRecommendation>): KnownRecommendation => ({
    key: 'k',
    ruleId: 'ebs-gp2',
    status: 'open',
    snoozedUntil: null,
    resourceCount: 1,
    resources: [{ id: 'a' }],
    ...over,
  });
  const same = { resourceCount: 1, resources: [{ id: 'a' }] };
  const more = { resourceCount: 2, resources: [{ id: 'a' }, { id: 'b' }] };

  it('keeps open, accepted, dismissed and snoozed as they are', () => {
    for (const status of ['open', 'accepted', 'dismissed'] as const)
      expect(whenFoundAgain(known({ status }), same, NOW)).toBeNull();
    const snoozed = known({ status: 'snoozed', snoozedUntil: new Date('2027-01-10') });
    expect(whenFoundAgain(snoozed, same, NOW)).toBeNull();
  });

  it('reopens when a new resource appears, a snooze ends, or a fix did not work', () => {
    const reopened = (over: Partial<KnownRecommendation>, found = same) =>
      whenFoundAgain(known(over), found, NOW)?.status;
    expect(reopened({ status: 'dismissed' }, more)).toBe('open');
    expect(reopened({ status: 'snoozed', snoozedUntil: new Date('2027-01-10') }, more)).toBe(
      'open',
    );
    expect(reopened({ status: 'snoozed', snoozedUntil: new Date('2026-12-30') })).toBe('open');
    expect(reopened({ status: 'implemented' })).toBe('open');
    expect(reopened({ status: 'resolved' })).toBe('open');
    // A cut-off list cannot show what is new.
    expect(reopened({ status: 'dismissed', resourceCount: 5 }, more)).toBeUndefined();
  });

  it('calls something fixed only when everything needed was read', () => {
    expect(isFixed(known({}), new Set())).toBe(true);
    expect(isFixed(known({}), new Set(['ebs-gp2']))).toBe(false);
    expect(isFixed(known({ status: 'dismissed' }), new Set())).toBe(false);
  });
});

describe('small parts', () => {
  it('groups gaps by area and reason', () => {
    const gap = { area: 'volumes' as const, reason: 'no permission' };
    expect(
      groupGaps([
        { ...gap, region: 'us-east-1' },
        { ...gap, region: 'eu-west-1' },
        { area: 'users', region: null, reason: 'no permission' },
      ]),
    ).toEqual([
      { area: 'Disks (EBS)', regions: ['eu-west-1', 'us-east-1'], reason: 'no permission' },
      { area: 'IAM users', regions: [], reason: 'no permission' },
    ]);
  });

  it('finds costs by ID when the bill uses ARNs', () => {
    const row = (id: string, total: number) => ({
      id,
      total,
      computeOnDemand: 0,
      computeCommitted: 0,
    });
    const costs = billedCosts({
      currency: 'USD',
      unusedCommitments: [],
      resources: [
        row('arn:aws:ec2:us-east-1:1:snapshot/snap-1', 3),
        row('snap-1', 1),
        row('arn:aws:elasticloadbalancing:us-east-1:1:loadbalancer/app/x/1', 5),
      ],
    });
    expect(costs?.byResource.get('snap-1')?.total).toBe(4);
    expect(
      costs?.byResource.get('arn:aws:elasticloadbalancing:us-east-1:1:loadbalancer/app/x/1')?.total,
    ).toBe(5);
    expect(billedCosts(null)).toBeNull();
  });

  it('plans daily scans and picks up lost ones', async () => {
    const repo = {
      failStaleRuns: vi.fn().mockResolvedValue(1),
      queuedRuns: vi.fn().mockResolvedValue(['lost']),
      createDueRuns: vi.fn().mockResolvedValue(['due']),
      failRunIfActive: vi.fn(),
    };
    const enqueue = vi.fn().mockResolvedValue(undefined);
    expect(await planScans({ repo, enqueue, now: () => NOW })).toEqual({ queued: 2, stale: 1 });
    expect(enqueue.mock.calls).toEqual([['lost'], ['due']]);
    expect(repo.createDueRuns).toHaveBeenCalledWith(new Date('2026-12-30T10:00:00Z'));
  });
});
