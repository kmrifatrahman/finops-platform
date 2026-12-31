import { describe, expect, it } from 'vitest';
import { type BilledCosts, type ResourceCost } from './costs.js';
import { evaluate, totalSaving } from './engine.js';
import { arg } from './helpers.js';
import {
  type AwsInventory,
  emptyAccount,
  emptyRegion,
  type Instance,
  type InstanceUsage,
  type RegionInventory,
} from './inventory.js';
import { halfSize, isNonProduction } from './rules/cost.js';
import { AWS_RULES } from './rules/index.js';
import { gravitonFamily, newerFamily, runtimeProblem } from './rules/operations.js';
import { exposure } from './rules/security.js';
import { sampleCosts, sampleInventory } from './sample.js';

const NOW = new Date('2026-12-31T00:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const instance = (over: Partial<Instance> = {}): Instance => ({
  id: 'i-1',
  name: 'web',
  type: 't4g.large',
  arm: true,
  windows: false,
  spot: false,
  state: 'running',
  stoppedAt: null,
  launchedAt: ago(100),
  zone: 'us-east-1a',
  imageId: 'ami-used',
  tokenRequired: true,
  volumeIds: ['vol-1'],
  tags: { owner: 'x' },
  ...over,
});
const usage = (over: Partial<InstanceUsage> = {}): InstanceUsage => ({
  days: 14,
  averageCpu: 30,
  maxCpu: 70,
  busyDays: 0,
  maxDailyNetworkBytes: 1e9,
  ...over,
});
const volume = { id: 'vol-1', name: null, type: 'gp3', sizeGb: 100, encrypted: true, attached: true, createdAt: ago(100), tags: { owner: 'x' } }; // prettier-ignore

/** A region in which every check passes. */
const healthy = (over: Partial<RegionInventory> = {}): RegionInventory => ({
  ...emptyRegion(),
  auditTrail: true,
  threatDetection: true,
  diskEncryptionDefault: true,
  instances: [instance()],
  usage: { 'i-1': usage() },
  volumes: [volume],
  snapshots: [
    {
      id: 'snap-1',
      name: null,
      description: null,
      volumeId: 'vol-1',
      startedAt: ago(1),
      sizeGb: 100,
    },
  ],
  alarmedInstances: ['i-1'],
  managedInstances: ['i-1'],
  ...over,
});
const inventory = (
  region: RegionInventory = healthy(),
  over: Partial<AwsInventory> = {},
): AwsInventory => ({
  accountId: '123456789012',
  takenAt: NOW.toISOString(),
  regions: { 'us-east-1': region },
  account: { ...emptyAccount(), budgets: 1 },
  gaps: [],
  ...over,
});
const cost = (total: number, onDemand = 0, committed = 0): ResourceCost => ({
  total,
  computeOnDemand: onDemand,
  computeCommitted: committed,
});
const billed = (entries: Record<string, ResourceCost>): BilledCosts => ({
  currency: 'USD',
  byResource: new Map(Object.entries(entries)),
  unusedCommitments: [],
});
const run = (inv: AwsInventory, costs: BilledCosts | null = null) =>
  evaluate(AWS_RULES, inv, costs).findings;
const only = (inv: AwsInventory, rule: string, costs: BilledCosts | null = null) =>
  run(inv, costs).filter((f) => f.ruleId === rule);
const account = (over: Partial<AwsInventory['account']>) =>
  inventory(healthy(), { account: { ...emptyAccount(), budgets: 1, ...over } });

const database = { id: 'db', arn: 'arn:db', engine: 'mysql', type: 'db.t4g.small', multiZone: true, cluster: false, public: false, encrypted: true, backupDays: 7, tags: { owner: 'x' } }; // prettier-ignore
const image = { id: 'ami-old', name: 'backup', createdAt: ago(200), lastLaunchedAt: null, snapshotIds: ['snap-a'] }; // prettier-ignore
const openGroup = (from: number | null, to = from, protocol = 'tcp') => ({
  id: 'sg-1',
  name: 'office',
  open: [{ protocol, from, to }],
});
const user = { name: 'eve', arn: 'arn:aws:iam::1:user/eve', hasPassword: true, hasMfa: true, keys: [] }; // prettier-ignore
const bucket = { name: 'files', region: 'us-east-1', public: false, hasLifecycle: false, standardBytes: 5e9 }; // prettier-ignore

/** For every rule: an account that has the problem. The healthy account above has none of them. */
const PROBLEMS: Record<string, AwsInventory> = {
  'ebs-unattached': inventory(healthy({ volumes: [volume, { ...volume, id: 'vol-2', attached: false }] })), // prettier-ignore
  'ec2-stopped': inventory(healthy({ instances: [instance({ state: 'stopped', stoppedAt: ago(40) })] })), // prettier-ignore
  'snapshot-orphaned': inventory(healthy({ snapshots: [{ id: 'snap-2', name: null, description: null, volumeId: 'vol-gone', startedAt: ago(40), sizeGb: 8 }] })), // prettier-ignore
  'image-unused': inventory(healthy({ images: [image] })),
  'address-idle': inventory(healthy({ addresses: [{ id: 'eipalloc-1', ip: '1.2.3.4', associated: false }] })), // prettier-ignore
  'load-balancer-empty': inventory(healthy({ loadBalancers: [{ arn: 'arn:lb', name: 'lb', createdAt: ago(30), targets: 0 }] })), // prettier-ignore
  'nat-gateway-idle': inventory(healthy({ natGateways: [{ id: 'nat-1', name: null, createdAt: ago(30), bytesOut: 0 }] })), // prettier-ignore
  'ec2-idle': inventory(healthy({ usage: { 'i-1': usage({ averageCpu: 1, maxCpu: 5, maxDailyNetworkBytes: 1e6 }) } })), // prettier-ignore
  'ec2-oversized': inventory(healthy({ usage: { 'i-1': usage({ averageCpu: 4, maxCpu: 30 }) } })),
  'ec2-schedule': inventory(healthy({ instances: [instance({ name: 'itr-dev' })] })),
  'reservation-ending': inventory(healthy({ reservations: [{ id: 'ri-1', type: 't3a.large', count: 2, endsAt: ago(-30) }] })), // prettier-ignore
  'logs-forever': inventory(healthy({ logGroups: [{ name: '/app', retentionDays: null, storedBytes: 100 }] })), // prettier-ignore
  's3-no-lifecycle': account({ buckets: [bucket] }),
  'budget-missing': account({ budgets: 0 }),
  'aws-suggestion': account({
    awsSuggestions: [{ resourceId: 'vol-1', resourceType: 'EbsVolume', region: 'us-east-1', action: 'Rightsize', current: '5000 IOPS', recommended: '3000 IOPS', effort: 'Low', monthlySaving: 10, currency: 'USD' }], // prettier-ignore
  }),
  'root-access-key': account({ root: { hasAccessKey: true, hasMfa: true } }),
  'root-mfa': account({ root: { hasAccessKey: false, hasMfa: false } }),
  'user-mfa': account({ users: [{ ...user, hasMfa: false }] }),
  'access-key-old': account({ users: [{ ...user, keys: [{ id: 'AKIAEXAMPLE1234', createdAt: ago(91), lastUsedAt: null }] }] }), // prettier-ignore
  'firewall-open': inventory(healthy({ securityGroups: [openGroup(22)], securityGroupsInUse: ['sg-1'] })), // prettier-ignore
  'firewall-unused-open': inventory(healthy({ securityGroups: [openGroup(3389)] })),
  's3-public': account({ buckets: [{ ...bucket, public: true }] }),
  'rds-public': inventory(healthy({ databases: [{ ...database, public: true }] })),
  'rds-unencrypted': inventory(healthy({ databases: [{ ...database, encrypted: false }] })),
  'ebs-unencrypted': inventory(healthy({ volumes: [{ ...volume, encrypted: false }] })),
  'ebs-encryption-default': inventory(healthy({ diskEncryptionDefault: false })),
  'imds-v1': inventory(healthy({ instances: [instance({ tokenRequired: false })] })),
  'audit-trail-missing': inventory(healthy({ auditTrail: false })),
  'threat-detection-off': inventory(healthy({ threatDetection: false })),
  'rds-single-zone': inventory(healthy({ databases: [{ ...database, multiZone: false }] })),
  'rds-backups': inventory(healthy({ databases: [{ ...database, backupDays: 1 }] })),
  'ec2-no-backup': inventory(healthy({ snapshots: [] })),
  'one-zone': inventory(healthy({ instances: [instance(), instance({ id: 'i-2' })] })),
  'ec2-busy': inventory(healthy({ usage: { 'i-1': usage({ averageCpu: 85, busyDays: 5 }) } })),
  'ec2-old-generation': inventory(healthy({ instances: [instance({ type: 'm4.large' })] })),
  'ebs-gp2': inventory(healthy({ volumes: [{ ...volume, type: 'gp2' }] })),
  'lambda-runtime': inventory(healthy({ functions: [{ name: 'f', arn: 'arn:f', runtime: 'python3.8', arm: true }] })), // prettier-ignore
  'ec2-no-alarm': inventory(healthy({ alarmedInstances: [] })),
  'ec2-not-managed': inventory(healthy({ managedInstances: [] })),
  untagged: inventory(healthy({ volumes: [{ ...volume, tags: { Name: 'x' } }] })),
  'ec2-graviton': inventory(healthy({ instances: [instance({ type: 't3a.large', arm: false })] })),
  'lambda-arm': inventory(healthy({ functions: [{ name: 'f', arn: 'arn:f', runtime: 'python3.13', arm: false }] })), // prettier-ignore
};

describe('every rule', () => {
  it('finds nothing in a healthy account', () => {
    const result = evaluate(AWS_RULES, inventory(), billed({}));
    expect(result.findings).toEqual([]);
    expect(result.checksRun).toBe(AWS_RULES.length);
    expect(result.incompleteRules).toEqual([]);
  });

  it('has a unique id and a test below', () => {
    const ids = AWS_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => !(id in PROBLEMS))).toEqual(['commitment-unused']); // from the bill
  });

  it.each(Object.entries(PROBLEMS))('%s reports its problem', (rule, inv) => {
    const [finding] = only(inv, rule);
    expect(finding).toBeDefined();
    expect(finding?.title).not.toBe('');
    expect(finding?.steps.length).toBeGreaterThan(0);
    expect(finding?.command ?? '').not.toContain('undefined');
  });

  it('gives the same output for the same input', () => {
    const inv = sampleInventory('123456789012', NOW);
    expect(evaluate(AWS_RULES, inv, sampleCosts())).toEqual(
      evaluate(AWS_RULES, inv, sampleCosts()),
    );
  });
});

describe('data that could not be read', () => {
  const noVolumes = PROBLEMS['snapshot-orphaned'] as AwsInventory;

  it('never treats an unread list as an empty one', () => {
    const inv = {
      ...noVolumes,
      gaps: [{ area: 'volumes' as const, region: 'us-east-1', reason: 'denied' }],
    };
    const result = evaluate(AWS_RULES, inv, null);
    expect(result.findings.filter((f) => f.ruleId === 'snapshot-orphaned')).toEqual([]);
    expect(result.incompleteRules).toContain('snapshot-orphaned');
    expect(result.incompleteRules).not.toContain('root-mfa');
  });

  it('skips account-wide checks, but keeps what a partly read list does show', () => {
    const inv = PROBLEMS['s3-public'] as AwsInventory;
    const gap = { area: 'buckets' as const, region: null, reason: 'denied' };
    expect(only({ ...inv, gaps: [gap] }, 's3-public')).toEqual([]);
    const partial = evaluate(AWS_RULES, { ...inv, gaps: [{ ...gap, partial: true }] }, null);
    expect(partial.findings.map((f) => f.ruleId)).toContain('s3-public');
    expect(partial.incompleteRules).toContain('s3-public');
  });
});

describe('savings', () => {
  it('come from the bill, and are unknown without one', () => {
    const inv = PROBLEMS['ebs-unattached'] as AwsInventory;
    const [known] = only(inv, 'ebs-unattached', billed({ 'vol-2': cost(8.004) }));
    expect(known).toMatchObject({ monthlySaving: 8, currency: 'USD' });
    const [unknown] = only(inv, 'ebs-unattached');
    expect(unknown).toMatchObject({ monthlySaving: null, currency: null });
  });

  it('count only on-demand hours: a reservation is paid for either way', () => {
    const inv = PROBLEMS['ec2-oversized'] as AwsInventory;
    const [reserved] = only(inv, 'ec2-oversized', billed({ 'i-1': cost(35, 0, 35) }));
    expect(reserved?.monthlySaving).toBe(0);
    expect(reserved?.resources[0]?.note).toContain('Covered by a reservation');
    const [onDemand] = only(inv, 'ec2-oversized', billed({ 'i-1': cost(60, 50) }));
    expect(onDemand?.monthlySaving).toBe(25);
    expect(onDemand?.title).toBe('Move web from t4g.large to t4g.medium');
  });

  it('do not count snapshots that a newer image still needs, or count one twice', () => {
    const images = [
      { ...image, id: 'ami-1', snapshotIds: ['snap-a', 'snap-shared'] },
      { ...image, id: 'ami-2', snapshotIds: ['snap-a'] },
      { ...image, id: 'ami-new', createdAt: ago(2), snapshotIds: ['snap-shared'] },
    ];
    const [finding] = only(
      inventory(healthy({ images })),
      'image-unused',
      billed({ 'snap-a': cost(3), 'snap-shared': cost(5) }),
    );
    expect(finding).toMatchObject({ resourceCount: 2, monthlySaving: 3 });
  });

  it('report an unused reservation without promising the money back', () => {
    const costs = {
      ...billed({}),
      unusedCommitments: [
        { id: 'arn:ri', description: 'db.t4g.small', service: 'RDS', region: 'us-east-1', cost: 17.34, period: '2026-12-01' }, // prettier-ignore
        {
          id: 'arn:tiny',
          description: 'x',
          service: 'EC2',
          region: null,
          cost: 0.2,
          period: '2026-12-01',
        },
      ],
    };
    const found = only(inventory(), 'commitment-unused', costs);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ title: 'Unused reservation: RDS', monthlySaving: null });
    expect(found[0]?.resources[0]?.note).toContain('17.34 USD');
  });

  it('count a resource once in the total, with its best saving', () => {
    const one = (id: string, saving: number) => ({
      monthlySaving: saving,
      resources: [{ id, saving }],
    });
    expect(totalSaving([one('a', 10), one('a', 25), one('b', 5)])).toBe(30);
    // Savings of resources beyond the stored list still count.
    expect(totalSaving([{ monthlySaving: 12, resources: [{ id: 'c', saving: 2 }] }])).toBe(12);
  });
});

describe('limits', () => {
  const idle = usage({ averageCpu: 1, maxCpu: 5, maxDailyNetworkBytes: 1e6 });

  it('an idle server is not also called oversized or put on a schedule', () => {
    const inv = inventory(
      healthy({ instances: [instance({ name: 'dev' })], usage: { 'i-1': idle } }),
    );
    expect(run(inv).map((f) => f.ruleId)).toEqual(['ec2-idle']);
  });

  it('servers without a week of figures, and spot servers, are left alone', () => {
    const few = inventory(healthy({ usage: { 'i-1': { ...idle, days: 6 } } }));
    const spot = inventory(
      healthy({ instances: [instance({ spot: true })], usage: { 'i-1': idle } }),
    );
    expect(run(few)).toEqual([]);
    expect(run(spot)).toEqual([]);
  });

  it('images used by a server or launch template, or launched recently, are kept', () => {
    const images = [
      { ...image, id: 'ami-used' },
      { ...image, id: 'ami-template' },
      { ...image, lastLaunchedAt: ago(10) },
    ];
    const inv = inventory(healthy({ images, launchTemplateImages: ['ami-template'] }));
    expect(only(inv, 'image-unused')).toEqual([]);
  });
});

describe('helpers', () => {
  it('finds half the size', () => {
    expect(halfSize('t3a.large')).toBe('t3a.medium');
    expect(halfSize('t4g.nano')).toBeNull();
    expect(halfSize('m5.large')).toBeNull();
    expect(halfSize('m5.24xlarge')).toBe('m5.12xlarge');
    expect(halfSize('m5.metal')).toBeNull();
  });

  it('recognises test systems by tag first, then name', () => {
    expect(isNonProduction({ name: 'itr-dev', tags: {} })).toBe(true);
    expect(isNonProduction({ name: 'device-api', tags: {} })).toBe(false);
    expect(isNonProduction({ name: 'dev', tags: { Environment: 'production' } })).toBe(false);
    expect(isNonProduction({ name: null, tags: { env: 'staging' } })).toBe(true);
  });

  it('judges open ports', () => {
    expect(exposure(openGroup(null, null, '-1'))).toEqual({ all: true, what: 'every port' });
    expect(exposure(openGroup(0, 65535))?.all).toBe(true);
    expect(exposure(openGroup(3000, 4000))?.what).toBe('MySQL (3306), Remote Desktop (3389)');
    expect(exposure(openGroup(443))).toBeNull();
    expect(exposure(openGroup(null, null, 'icmp'))).toBeNull();
  });

  it('knows runtimes and server families', () => {
    expect(runtimeProblem('nodejs20.x', NOW)).toBe('out of support');
    expect(runtimeProblem('dotnet8', NOW)).toBe('out of support');
    expect(runtimeProblem('nodejs22.x', NOW)).toBe('support ends on 2027-05-30');
    expect(runtimeProblem('nodejs22.x', new Date('2027-06-01'))).toBe('out of support');
    expect(runtimeProblem('python3.13', NOW)).toBeNull();
    expect(runtimeProblem('nodejs30.x', NOW)).toBeNull();
    expect(newerFamily('t2.micro')).toBe('t3 or t4g');
    expect(newerFamily('t3.micro')).toBeNull();
    expect(gravitonFamily('m5ad.large')).toBe('m7g');
    expect(gravitonFamily('m7g.large')).toBeNull();
  });

  it('never puts a hostile name into a command', () => {
    expect(arg('my-bucket', 'bucket')).toBe('my-bucket');
    for (const bad of ['x; rm -rf /', '$(curl evil)', '`id`', '--profile', "a'b", 'a\nb', null])
      expect(arg(bad, 'bucket')).toBe('<bucket>');
  });
});
