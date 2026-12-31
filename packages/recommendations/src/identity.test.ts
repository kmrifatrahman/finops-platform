import { describe, expect, it } from 'vitest';
import { evaluate } from './engine.js';
import { identities } from './identity.js';
import { type AwsInventory, emptyAccount, emptyRegion } from './inventory.js';
import { AWS_RULES } from './rules/index.js';
import { sampleCosts, sampleInventory } from './sample.js';

const ACCOUNT = '123456789012';
const server = 'i-0abc1234def567890';
const disk = { type: 'gp3', sizeGb: 8, encrypted: false, createdAt: null, tags: {} };
const snapshot = { volumeId: null, startedAt: '2026-01-01T00:00:00Z', sizeGb: 8, name: null };
const inventory: AwsInventory = {
  accountId: ACCOUNT,
  takenAt: '2026-12-31T00:00:00Z',
  gaps: [],
  regions: {
    'us-east-1': {
      ...emptyRegion(),
      instances: [
        {
          id: server,
          name: 'shop',
          type: 't3.large',
          arm: false,
          windows: false,
          spot: false,
          state: 'running',
          stoppedAt: null,
          launchedAt: null,
          zone: null,
          imageId: null,
          tokenRequired: true,
          volumeIds: ['vol-1'],
          tags: {},
        },
      ],
      volumes: [
        { ...disk, id: 'vol-1', name: null, attached: true },
        { ...disk, id: 'vol-2', name: 'old data', attached: false },
      ],
      snapshots: [
        { ...snapshot, id: 'snap-1', volumeId: 'vol-1', description: null },
        { ...snapshot, id: 'snap-2', description: `Created by CreateImage(${server}) for ami-1` },
        { ...snapshot, id: 'snap-3', description: 'before the upgrade' },
      ],
      images: [
        { id: 'ami-1', name: `DLM_policy-0551bf94a837d527f_i-0e92b2e182212bcb2_04.17.2026`, createdAt: '', lastLaunchedAt: null, snapshotIds: [] }, // prettier-ignore
      ],
    },
  },
  account: {
    ...emptyAccount(),
    users: [
      {
        name: 'ana',
        arn: `arn:aws:iam::${ACCOUNT}:user/ana`,
        hasPassword: true,
        hasMfa: true,
        keys: [{ id: 'AKIAEXAMPLEWXYZ', createdAt: '', lastUsedAt: null }],
      },
    ],
    awsSuggestions: [
      {
        resourceId: 'vol-2',
        resourceType: 'EbsVolume',
        region: 'us-east-1',
        action: 'Rightsize',
        current: 'a',
        recommended: 'b',
        effort: 'Low',
        monthlySaving: 5,
        currency: 'USD',
      },
    ],
  },
};
const identify = identities(inventory);
const inRegion = (id: string) => identify(id, 'us-east-1');

describe('identities', () => {
  it('gives the type, name and ARN', () => {
    expect(inRegion(server)).toEqual({
      type: 'Server (EC2)',
      name: 'shop',
      arn: `arn:aws:ec2:us-east-1:${ACCOUNT}:instance/${server}`,
      context: null,
    });
    expect(identify(server, 'eu-west-1')).toBeNull();
  });

  it('says what unnamed disks and backups belong to', () => {
    expect(inRegion('vol-1')).toMatchObject({ name: null, context: 'Attached to shop' });
    expect(inRegion('vol-2')).toMatchObject({ name: 'old data', context: 'Not attached' });
    expect(inRegion('snap-1')?.context).toBe('Made from a disk of shop');
    expect(inRegion('snap-2')?.context).toBe('Made from server shop');
    expect(inRegion('snap-3')?.context).toBe('before the upgrade');
    // The policy ID in the name is not a server.
    expect(inRegion('ami-1')?.context).toBe('Made from server i-0e92b2e182212bcb2');
  });

  it('knows what is not in the inventory lists', () => {
    const user = `arn:aws:iam::${ACCOUNT}:user/ana`;
    expect(identify(`${user}#WXYZ`, null)).toMatchObject({ type: 'Access key', arn: user });
    expect(identify(ACCOUNT, null)?.type).toBe('AWS account');
    expect(identify('ap-northeast-1', 'ap-northeast-1')?.type).toBe('Region');
    const bill = (arn: string) => identify(arn, 'us-east-1')?.type;
    expect(bill(`arn:aws:ec2:us-east-1:${ACCOUNT}:reserved-instances/x`)).toBe('Server reservation'); // prettier-ignore
    expect(bill(`arn:aws:rds:us-east-1:${ACCOUNT}:ri:x`)).toBe('Database reservation');
    expect(bill(`arn:aws:savingsplans::${ACCOUNT}:savingsplan/x`)).toBe('Savings plan');
    expect(inRegion(`arn:aws:ec2:us-east-1:${ACCOUNT}:volume/vol-2`)?.name).toBe('old data');
  });

  it("puts the name, not the ID, in the title of AWS's own suggestions", () => {
    const { findings } = evaluate(AWS_RULES, inventory, null);
    const found = findings.find((f) => f.ruleId === 'aws-suggestion');
    expect(found?.title).toBe('Resize disk old data');
    expect(found?.key).toBe('aws-suggestion:vol-2'); // unchanged, so decisions are kept
    expect(found?.resources[0]).toMatchObject({ name: 'old data', type: 'Disk (EBS)' });
  });

  it('leaves no resource of the sample account without a type', () => {
    const { findings } = evaluate(AWS_RULES, sampleInventory(ACCOUNT, new Date()), sampleCosts());
    const untyped = findings.flatMap((f) => f.resources).filter((r) => r.type === null);
    expect(untyped).toEqual([]);
  });
});
