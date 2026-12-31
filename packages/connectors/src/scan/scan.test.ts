import { AWS_RULES, evaluate } from '@finops/recommendations';
import { describe, expect, it, vi } from 'vitest';
import { AWS_READ_OPERATIONS } from '../cloud/aws-guard.js';
import { isPublicBucket } from './aws-account.js';
import { type AwsScanClients } from './aws-clients.js';
import { stoppedAt } from './aws-region.js';
import { allPages, inPool } from './pool.js';
import { gapReason, readAwsInventory } from './source.js';

const NOW = new Date('2026-12-31T10:00:00Z');
const DAY = 86_400_000;
const awsError = (name: string, message = name) => Object.assign(new Error(message), { name });

type Reply = (input: Record<string, unknown>, service: string, region: string) => unknown;

/** Answers by operation name; everything not listed answers with an empty result. */
function fakeClients(replies: Record<string, Reply>) {
  const sent: string[] = [];
  const service = (name: string) => (region?: string) => ({
    send: (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const operation = command.constructor.name.replace(/Command$/, '');
      sent.push(command.constructor.name);
      return new Promise((resolve) => {
        resolve(replies[operation]?.(command.input, name, region ?? 'global') ?? {});
      });
    },
  });
  const names = ['ec2', 'cloudwatch', 'logs', 'elb', 'rds', 'lambda', 'cloudtrail', 'guardduty', 'ssm', 's3', 's3control', 'iam', 'budgets', 'costHub']; // prettier-ignore
  const clients = {
    ...Object.fromEntries(names.map((n) => [n, service(n)])),
    destroy: vi.fn(),
  } as unknown as AwsScanClients;
  return { clients, sent };
}

const base: Record<string, Reply> = {
  DescribeRegions: () => ({ Regions: [{ RegionName: 'us-east-1' }, { RegionName: 'eu-west-1' }] }),
  GetAccountSummary: () => ({ SummaryMap: { AccountAccessKeysPresent: 1, AccountMFAEnabled: 1 } }),
};
const scan = (replies: Record<string, Reply>, onError = vi.fn()) => {
  const { clients, sent } = fakeClients({ ...base, ...replies });
  return readAwsInventory({
    clients,
    accountId: '123456789012',
    homeRegion: 'us-east-1',
    now: NOW,
    onError,
  }).then((inventory) => ({ inventory, sent, onError }));
};

describe('readAwsInventory', () => {
  it('reads servers over several pages, with their usage', async () => {
    const instance = (InstanceId: string, state = 'running') => ({
      InstanceId,
      InstanceType: 't3a.large',
      Architecture: 'x86_64',
      PlatformDetails: 'Linux/UNIX',
      State: { Name: state },
      StateTransitionReason: state === 'stopped' ? 'User initiated (2026-10-02 08:11:13 GMT)' : '',
      LaunchTime: new Date('2026-01-01'),
      Placement: { AvailabilityZone: 'us-east-1a' },
      MetadataOptions: { HttpTokens: 'optional', HttpEndpoint: 'enabled' },
      BlockDeviceMappings: [{ Ebs: { VolumeId: `vol-${InstanceId}` } }],
      Tags: [{ Key: 'Name', Value: `srv ${InstanceId}` }],
    });
    const { inventory } = await scan({
      DescribeInstances: (input, _s, region) => {
        if (region !== 'us-east-1') return {};
        return input.NextToken
          ? { Reservations: [{ Instances: [instance('i-2', 'stopped'), instance('i-3', 'terminated')] }] } // prettier-ignore
          : { Reservations: [{ Instances: [instance('i-1')] }], NextToken: 'more' };
      },
      GetMetricData: (input) => {
        const queries = input.MetricDataQueries as { Id: string; MetricStat: { Stat: string; Metric: { MetricName: string } } }[]; // prettier-ignore
        expect(input.EndTime).toEqual(new Date('2026-12-31T00:00:00Z'));
        expect((input.EndTime as Date).getTime() - (input.StartTime as Date).getTime()).toBe(14 * DAY); // prettier-ignore
        const values: Record<string, number[]> = {
          'CPUUtilization Average': [2, 4, 90],
          'CPUUtilization Maximum': [10, 99, 95],
          'NetworkIn Sum': [100, 300, 200],
          'NetworkOut Sum': [10, 30, 20],
        };
        return {
          MetricDataResults: queries.map((q) => ({
            Id: q.Id,
            Values: values[`${q.MetricStat.Metric.MetricName} ${q.MetricStat.Stat}`],
          })),
        };
      },
    });
    const region = inventory.regions['us-east-1'];
    expect(region?.instances.map((i) => [i.id, i.name, i.state, i.tokenRequired])).toEqual([
      ['i-1', 'srv i-1', 'running', false],
      ['i-2', 'srv i-2', 'stopped', false],
    ]);
    expect(region?.instances[1]?.stoppedAt).toBe('2026-10-02T08:11:13.000Z');
    // Only the running server is measured.
    expect(region?.usage).toEqual({
      'i-1': { days: 3, averageCpu: 32, maxCpu: 99, busyDays: 1, maxDailyNetworkBytes: 330 },
    });
    expect(inventory.account.root).toEqual({ hasAccessKey: true, hasMfa: true });
    expect(inventory.gaps).toEqual([]);
  });

  it('records what it may not read, and still returns the rest', async () => {
    const { inventory, onError } = await scan({
      DescribeVolumes: (_i, _s, region) => {
        if (region === 'eu-west-1')
          throw awsError('UnauthorizedOperation', 'arn:aws:iam::1:role/x');
        return { Volumes: [{ VolumeId: 'vol-1', State: 'available', Size: 8, Encrypted: true }] };
      },
      ListRecommendations: () => {
        throw awsError('AccessDeniedException', 'AWS account is not enrolled for recommendations');
      },
    });
    expect(inventory.regions['us-east-1']?.volumes).toHaveLength(1);
    expect(inventory.gaps).toHaveLength(2);
    expect(inventory.gaps).toContainEqual({
      area: 'volumes',
      region: 'eu-west-1',
      reason: expect.stringContaining('no permission') as string,
    });
    expect(inventory.gaps.map((g) => g.reason).join()).toContain('It is free to use');
    expect(JSON.stringify(inventory.gaps)).not.toContain('arn:'); // AWS text only in our logs
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('stops when the sign-in has expired instead of reporting an empty account', async () => {
    await expect(
      scan({
        DescribeVolumes: () => {
          throw awsError('ExpiredTokenException');
        },
      }),
    ).rejects.toThrow('ExpiredTokenException');
  });

  it('counts a trail only when it is switched on, and asks for its status once', async () => {
    const trail = { TrailARN: 'arn:t', HomeRegion: 'us-east-1', IsMultiRegionTrail: true };
    const on = await scan({
      DescribeTrails: () => ({ trailList: [trail] }),
      GetTrailStatus: () => ({ IsLogging: true }),
    });
    expect(Object.values(on.inventory.regions).map((r) => r.auditTrail)).toEqual([true, true]);
    expect(on.sent.filter((c) => c === 'GetTrailStatusCommand')).toHaveLength(1);
    const off = await scan({
      DescribeTrails: () => ({ trailList: [trail] }),
      GetTrailStatus: () => ({ IsLogging: false }),
    });
    expect(Object.values(off.inventory.regions).map((r) => r.auditTrail)).toEqual([false, false]);
  });

  it('reads users and buckets, and keeps going when one bucket is locked', async () => {
    const { inventory } = await scan({
      ListUsers: () => ({ Users: [{ UserName: 'eve', Arn: 'arn:eve' }, { UserName: 'bot' }] }),
      GetLoginProfile: (i) => {
        if (i.UserName === 'bot') throw awsError('NoSuchEntityException');
        return { LoginProfile: {} };
      },
      ListAccessKeys: (i) => ({
        AccessKeyMetadata:
          i.UserName === 'bot'
            ? [
                { AccessKeyId: 'AKIA1', Status: 'Active', CreateDate: new Date('2025-01-01') },
                { AccessKeyId: 'AKIA2', Status: 'Inactive', CreateDate: new Date('2025-01-01') },
              ]
            : [],
      }),
      ListBuckets: () => ({
        Buckets: [
          { Name: 'open', BucketRegion: 'eu-west-1' },
          { Name: 'locked', BucketRegion: 'us-east-1' },
        ],
      }),
      GetPublicAccessBlock: () => {
        throw awsError('NoSuchPublicAccessBlockConfiguration');
      },
      GetBucketPolicyStatus: () => ({ PolicyStatus: { IsPublic: true } }),
      GetBucketAcl: (i) => {
        if (i.Bucket === 'locked') throw awsError('AccessDenied');
        return { Grants: [] };
      },
      GetBucketLifecycleConfiguration: () => {
        throw awsError('NoSuchLifecycleConfiguration');
      },
      GetMetricData: () => ({ MetricDataResults: [{ Id: 'm0', Values: [5e9, 6e9] }] }),
    });
    expect(inventory.account.users).toEqual([
      { name: 'eve', arn: 'arn:eve', hasPassword: true, hasMfa: false, keys: [] },
      {
        name: 'bot',
        arn: 'bot',
        hasPassword: false,
        hasMfa: false,
        keys: [{ id: 'AKIA1', createdAt: '2025-01-01T00:00:00.000Z', lastUsedAt: null }],
      },
    ]);
    expect(inventory.account.buckets).toEqual([
      { name: 'open', region: 'eu-west-1', public: true, hasLifecycle: false, standardBytes: 6e9 },
    ]);
    expect(inventory.gaps).toMatchObject([{ area: 'buckets', region: null, partial: true }]);
    const { findings } = evaluate(AWS_RULES, inventory, null);
    expect(findings.map((f) => f.key)).toContain('s3-public:open');
  });

  it('sends only operations the read-only guard allows', async () => {
    const { sent } = await scan({
      DescribeLoadBalancers: () => ({ LoadBalancers: [{ LoadBalancerArn: 'arn:lb' }] }),
      DescribeTargetGroups: () => ({ TargetGroups: [{ TargetGroupArn: 'arn:tg' }] }),
      ListDetectors: () => ({ DetectorIds: ['d'] }),
      GetDetector: () => ({ Status: 'ENABLED' }),
    });
    expect(new Set(sent).size).toBeGreaterThan(25);
    for (const operation of sent) expect(AWS_READ_OPERATIONS).toContain(operation);
  });
});

describe('isPublicBucket', () => {
  const open = { policyPublic: true, aclPublic: false };
  it('respects blocks on the bucket and on the account', () => {
    expect(isPublicBucket({ ...open, blocks: [undefined, undefined] })).toBe(true);
    expect(isPublicBucket({ ...open, blocks: [undefined, { RestrictPublicBuckets: true }] })).toBe(
      false,
    );
    expect(isPublicBucket({ ...open, blocks: [{ IgnorePublicAcls: true }] })).toBe(true);
    expect(
      isPublicBucket({
        policyPublic: false,
        aclPublic: true,
        blocks: [{ IgnorePublicAcls: true }],
      }),
    ).toBe(false);
  });
});

describe('small parts', () => {
  it('reads the stop time AWS gives', () => {
    expect(stoppedAt('User initiated (2026-10-02 08:11:13 GMT)')).toBe('2026-10-02T08:11:13.000Z');
    expect(stoppedAt('')).toBeNull();
  });

  it('explains gaps without AWS details', () => {
    expect(gapReason(awsError('AccessDenied'), 'users')).toContain('no permission');
    expect(gapReason(awsError('OptInRequired'), 'instances')).toContain('not switched on');
    expect(gapReason(awsError('TimeoutError'), 'instances')).toContain('did not answer');
  });

  it('limits work at once and keeps the order', async () => {
    let active = 0;
    let most = 0;
    const out = await inPool([3, 1, 2], 2, async (n) => {
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, n));
      active--;
      return n * 2;
    });
    expect(out).toEqual([6, 2, 4]);
    expect(most).toBe(2);
  });

  it('refuses to return half a list', async () => {
    let n = 0;
    await expect(
      allPages(() => Promise.resolve({ items: [1], next: String(n++) })),
    ).rejects.toThrow('too many pages');
  });
});
