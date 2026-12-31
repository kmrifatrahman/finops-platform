import { DescribeBudgetsCommand } from '@aws-sdk/client-budgets';
import { ListRecommendationsCommand } from '@aws-sdk/client-cost-optimization-hub';
import {
  GetAccessKeyLastUsedCommand,
  GetAccountSummaryCommand,
  GetLoginProfileCommand,
  ListAccessKeysCommand,
  ListMFADevicesCommand,
  ListUsersCommand,
} from '@aws-sdk/client-iam';
import {
  GetBucketAclCommand,
  GetBucketLifecycleConfigurationCommand,
  GetBucketPolicyStatusCommand,
  GetPublicAccessBlockCommand,
  ListBucketsCommand,
  type PublicAccessBlockConfiguration,
} from '@aws-sdk/client-s3';
import { GetPublicAccessBlockCommand as GetAccountPublicAccessBlockCommand } from '@aws-sdk/client-s3-control';
import { type AccountArea, type AccountInventory, type Bucket } from '@finops/recommendations';
import { awsErrorName } from '../cloud/aws-reader.js';
import { type AwsScanClients } from './aws-clients.js';
import { dailyMetrics } from './aws-region.js';
import { allPages, inPool } from './pool.js';

const AT_ONCE = 5;

/** The answer, or `fallback` when AWS says the setting simply does not exist. */
async function orIfMissing<T>(read: Promise<T>, missing: RegExp, fallback: T): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (missing.test(awsErrorName(error))) return fallback;
    throw error;
  }
}

const EVERYONE = /\/groups\/global\/(AllUsers|AuthenticatedUsers)$/;

/** Public only if a policy or access list opens the bucket and no block (bucket or account) stops it. */
export function isPublicBucket(input: {
  policyPublic: boolean;
  aclPublic: boolean;
  blocks: (PublicAccessBlockConfiguration | undefined)[];
}): boolean {
  const policyBlocked = input.blocks.some((b) => b?.RestrictPublicBuckets);
  const aclBlocked = input.blocks.some((b) => b?.IgnorePublicAcls);
  return (input.policyPublic && !policyBlocked) || (input.aclPublic && !aclBlocked);
}

export type AccountReaders = {
  [A in AccountArea]: (skipped: (error: unknown) => void) => Promise<AccountInventory[A]>;
};

/** `skipped` reports a single item that could not be read; the rest of the list is kept. */
export function accountReaders(
  clients: AwsScanClients,
  accountId: string,
  homeRegion: string,
  now: Date,
): AccountReaders {
  const iam = clients.iam();
  return {
    root: async () => {
      const { SummaryMap } = await iam.send(new GetAccountSummaryCommand({}));
      const value = (key: string) => (SummaryMap as Record<string, number> | undefined)?.[key];
      const keys = value('AccountAccessKeysPresent');
      const mfa = value('AccountMFAEnabled');
      if (keys === undefined || mfa === undefined) throw new Error('incomplete account summary');
      return { hasAccessKey: keys > 0, hasMfa: mfa > 0 };
    },
    users: async (skipped) => {
      const users = await allPages(async (Marker) => {
        const out = await iam.send(new ListUsersCommand({ Marker }));
        return { items: out.Users, next: out.Marker };
      });
      const read = await inPool(users, AT_ONCE, async (u) => {
        const UserName = u.UserName ?? '';
        try {
          const [password, devices, keys] = await Promise.all([
            orIfMissing(
              iam.send(new GetLoginProfileCommand({ UserName })).then(() => true),
              /^NoSuchEntity/,
              false,
            ),
            iam.send(new ListMFADevicesCommand({ UserName })),
            iam.send(new ListAccessKeysCommand({ UserName })),
          ]);
          const active = (keys.AccessKeyMetadata ?? []).filter((k) => k.Status === 'Active');
          return {
            name: UserName,
            arn: u.Arn ?? UserName,
            hasPassword: password,
            hasMfa: (devices.MFADevices ?? []).length > 0,
            keys: await Promise.all(
              active.map(async (k) => {
                const used = await iam.send(
                  new GetAccessKeyLastUsedCommand({ AccessKeyId: k.AccessKeyId }),
                );
                return {
                  id: k.AccessKeyId ?? '',
                  createdAt: (k.CreateDate ?? now).toISOString(),
                  lastUsedAt: used.AccessKeyLastUsed?.LastUsedDate?.toISOString() ?? null,
                };
              }),
            ),
          };
        } catch (error) {
          skipped(error);
          return null;
        }
      });
      return read.filter((u) => u !== null);
    },
    buckets: async (skipped) => {
      const buckets = await allPages(async (ContinuationToken) => {
        // BucketRegion is only returned when a page size is given.
        const out = await clients
          .s3(homeRegion)
          .send(new ListBucketsCommand({ MaxBuckets: 1000, ContinuationToken }));
        return { items: out.Buckets, next: out.ContinuationToken };
      });
      if (buckets.length === 0) return [];
      const accountBlock = await orIfMissing(
        clients
          .s3control(homeRegion)
          .send(new GetAccountPublicAccessBlockCommand({ AccountId: accountId }))
          .then((o) => o.PublicAccessBlockConfiguration),
        /^NoSuchPublicAccessBlockConfiguration/,
        undefined,
      );

      const read = await inPool(buckets, AT_ONCE, async (b): Promise<Bucket | null> => {
        const Bucket = b.Name ?? '';
        const region = b.BucketRegion ?? homeRegion;
        const s3 = clients.s3(region);
        try {
          const [block, policyPublic, acl, hasLifecycle] = await Promise.all([
            orIfMissing(
              s3
                .send(new GetPublicAccessBlockCommand({ Bucket }))
                .then((o) => o.PublicAccessBlockConfiguration),
              /^NoSuchPublicAccessBlockConfiguration/,
              undefined,
            ),
            orIfMissing(
              s3
                .send(new GetBucketPolicyStatusCommand({ Bucket }))
                .then((o) => o.PolicyStatus?.IsPublic === true),
              /^NoSuchBucketPolicy/,
              false,
            ),
            s3.send(new GetBucketAclCommand({ Bucket })),
            orIfMissing(
              s3
                .send(new GetBucketLifecycleConfigurationCommand({ Bucket }))
                .then((o) => (o.Rules ?? []).some((r) => r.Status === 'Enabled')),
              /^NoSuchLifecycleConfiguration/,
              false,
            ),
          ]);
          return {
            name: Bucket,
            region,
            public: isPublicBucket({
              policyPublic,
              aclPublic: (acl.Grants ?? []).some((g) => EVERYONE.test(g.Grantee?.URI ?? '')),
              blocks: [block, accountBlock],
            }),
            hasLifecycle,
            standardBytes: null,
          };
        } catch (error) {
          skipped(error);
          return null;
        }
      });
      const found = read.filter((b) => b !== null);

      // Bucket sizes are published once a day in the bucket's own region.
      const regions = [...new Set(found.map((b) => b.region ?? homeRegion))];
      await inPool(regions, AT_ONCE, async (region) => {
        const here = found.filter((b) => b.region === region);
        try {
          const sizes = await dailyMetrics(
            clients,
            region,
            now,
            3,
            here.map((b) => ({
              key: b.name,
              namespace: 'AWS/S3',
              metric: 'BucketSizeBytes',
              stat: 'Average',
              dimensions: { BucketName: b.name, StorageType: 'StandardStorage' },
            })),
          );
          for (const b of here) {
            const values = sizes.get(b.name) ?? [];
            b.standardBytes = values.length === 0 ? null : Math.max(...values);
          }
        } catch (error) {
          skipped(error);
        }
      });
      return found;
    },
    budgets: async () => {
      const budgets = await allPages(async (NextToken) => {
        const out = await clients
          .budgets()
          .send(new DescribeBudgetsCommand({ AccountId: accountId, NextToken }));
        return { items: out.Budgets, next: out.NextToken };
      });
      return budgets.length;
    },
    awsSuggestions: async () => {
      const items = await allPages(async (nextToken) => {
        const out = await clients
          .costHub()
          .send(new ListRecommendationsCommand({ filter: { accountIds: [accountId] }, nextToken }));
        return { items: out.items, next: out.nextToken };
      });
      return items.map((i) => ({
        resourceId: i.resourceId ?? i.recommendationId ?? '',
        resourceType: i.currentResourceType ?? 'resource',
        region: i.region ?? null,
        action: i.actionType ?? '',
        current: i.currentResourceSummary ?? 'not given',
        recommended: i.recommendedResourceSummary ?? 'not given',
        effort: i.implementationEffort ?? '',
        monthlySaving: i.estimatedMonthlySavings ?? 0,
        currency: i.currencyCode ?? 'USD',
      }));
    },
  };
}
