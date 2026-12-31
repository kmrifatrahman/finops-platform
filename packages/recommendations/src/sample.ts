import { type BilledCosts } from './costs.js';
import {
  type AwsInventory,
  emptyAccount,
  emptyRegion,
  type Instance,
  type Volume,
} from './inventory.js';

const daysBefore = (now: Date, days: number) =>
  new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const server = (id: string, name: string, over: Partial<Instance>): Instance => ({
  id,
  name,
  type: 't3.large',
  arm: false,
  windows: false,
  spot: false,
  state: 'running',
  stoppedAt: null,
  launchedAt: null,
  zone: 'us-east-1a',
  imageId: null,
  tokenRequired: true,
  volumeIds: [],
  tags: { Name: name, owner: 'platform' },
  ...over,
});
const disk = (id: string, over: Partial<Volume>): Volume => ({
  id,
  name: null,
  type: 'gp3',
  sizeGb: 100,
  encrypted: true,
  attached: true,
  createdAt: null,
  tags: { owner: 'platform' },
  ...over,
});

/** A small invented account with a few typical problems, for development and tests (ADR-017). */
export function sampleInventory(accountId: string, now: Date): AwsInventory {
  const launchedAt = daysBefore(now, 200);
  return {
    accountId,
    takenAt: now.toISOString(),
    gaps: [],
    regions: {
      'us-east-1': {
        ...emptyRegion(),
        auditTrail: true,
        diskEncryptionDefault: true,
        instances: [
          server('i-0aaa000000000001', 'legacy-reports', {
            launchedAt,
            volumeIds: ['vol-0aaa00000001'],
          }),
          server('i-0aaa000000000002', 'staging-api', {
            type: 'm5.xlarge',
            launchedAt,
            zone: 'us-east-1b',
            volumeIds: ['vol-0aaa00000002'],
          }),
        ],
        usage: {
          'i-0aaa000000000001': { days: 14, averageCpu: 1.2, maxCpu: 6, busyDays: 0, maxDailyNetworkBytes: 900_000 }, // prettier-ignore
          'i-0aaa000000000002': { days: 14, averageCpu: 22, maxCpu: 71, busyDays: 0, maxDailyNetworkBytes: 8e9 }, // prettier-ignore
        },
        volumes: [
          disk('vol-0aaa00000001', { type: 'gp2' }),
          disk('vol-0aaa00000002', { encrypted: false }),
          disk('vol-0aaa00000003', {
            attached: false,
            sizeGb: 500,
            createdAt: daysBefore(now, 90),
          }),
        ],
        securityGroups: [
          {
            id: 'sg-0aaa0001',
            name: 'office-access',
            open: [{ protocol: 'tcp', from: 22, to: 22 }],
          },
          { id: 'sg-0aaa0002', name: 'web', open: [{ protocol: 'tcp', from: 443, to: 443 }] },
        ],
        securityGroupsInUse: ['sg-0aaa0001', 'sg-0aaa0002'],
        logGroups: [{ name: '/aws/lambda/orders', retentionDays: null, storedBytes: 5e9 }],
      },
    },
    account: {
      ...emptyAccount(),
      users: [
        { name: 'deploy', arn: `arn:aws:iam::${accountId}:user/deploy`, hasPassword: true, hasMfa: false, keys: [] }, // prettier-ignore
      ],
    },
  };
}

export function sampleCosts(): BilledCosts {
  const compute = (n: number) => ({ total: n, computeOnDemand: n, computeCommitted: 0 });
  const storage = (n: number) => ({ total: n, computeOnDemand: 0, computeCommitted: 0 });
  return {
    currency: 'USD',
    unusedCommitments: [],
    byResource: new Map([
      ['i-0aaa000000000001', compute(60.74)],
      ['i-0aaa000000000002', compute(140.16)],
      ['vol-0aaa00000001', storage(10)],
      ['vol-0aaa00000002', storage(8)],
      ['vol-0aaa00000003', storage(40)],
    ]),
  };
}
