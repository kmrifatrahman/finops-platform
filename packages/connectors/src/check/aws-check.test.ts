import { type ListObjectsV2Command } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { type SourceConnection } from '../billing/types.js';
import { type S3Like } from '../cloud/aws-reader.js';
import { AWS_READ_OPERATIONS } from '../cloud/aws-guard.js';
import { AWS_ROLE_READ_ACTIONS } from '../onboarding/aws.js';
import { type AwsScanClients } from '../scan/aws-clients.js';
import { checkAwsConnection } from './aws-check.js';

const connection: SourceConnection = {
  id: 'c0000000-0000-4000-8000-0000000000a1',
  tenantId: 'a0000000-0000-4000-8000-00000000000a',
  provider: 'aws',
  config: { accountId: '111122223333', exportBucket: 'acme-exports' },
  externalId: 'ext-123',
};
const awsError = (name: string, message = name) => Object.assign(new Error(message), { name });

/** Settings reads answer with nothing, or with the error given for an operation. */
function fakeClients(fail: (operation: string) => Error | undefined) {
  const sent: string[] = [];
  const service = () => ({
    send: (command: { constructor: { name: string } }) => {
      sent.push(command.constructor.name);
      const error = fail(command.constructor.name.replace(/Command$/, ''));
      return error ? Promise.reject(error) : Promise.resolve({});
    },
  });
  const clients = new Proxy({}, { get: () => service }) as unknown as AwsScanClients;
  return { clients, sent };
}
/** A bucket with (or without) a FOCUS export for December. */
const fakeS3 = (state: 'filled' | 'empty' | Error): S3Like => ({
  send: vi.fn((command: ListObjectsV2Command) => {
    if (state instanceof Error) return Promise.reject(state);
    if ('Key' in command.input) return Promise.reject(awsError('AccessDenied'));
    const Key = 'cloudopt/focus/x/metadata/BILLING_PERIOD=2026-12/x-Manifest.json';
    return Promise.resolve({ Contents: state === 'filled' ? [{ Key }] : [] });
  }) as unknown as S3Like['send'],
});

const check = async (
  options: {
    role?: Error;
    bucket?: 'filled' | 'empty' | Error;
    fail?: (op: string) => Error | undefined;
  } = {},
) => {
  const { clients, sent } = fakeClients(options.fail ?? (() => undefined));
  const items = await checkAwsConnection({
    connection,
    access: {
      s3: fakeS3(options.bucket ?? 'empty'),
      credentials: () => (options.role ? Promise.reject(options.role) : Promise.resolve({})),
    },
    clients,
    now: new Date('2027-01-01T00:30:00Z'),
  });
  return { sent, items, status: Object.fromEntries(items.map((i) => [i.id, i.status])) };
};

describe('checkAwsConnection', () => {
  it('passes a finished setup and says that the first bills take a day', async () => {
    const { status, items, sent } = await check();
    expect(status).toEqual({ access: 'passed', bills: 'waiting', settings: 'passed' });
    expect(items[1]?.message).toContain('within 24 hours');
    for (const operation of sent) expect(AWS_READ_OPERATIONS).toContain(operation);
  });

  it('stops at the role when it is not there yet, and names it', async () => {
    const { status, items, sent } = await check({ role: awsError('AccessDenied') });
    expect(status).toEqual({ access: 'failed', bills: 'skipped', settings: 'skipped' });
    expect(items[0]?.message).toContain('arn:aws:iam::111122223333:role/CloudOptReadOnly');
    expect(sent).toEqual([]);
  });

  it('names a missing bucket, and files it may list but not read', async () => {
    const noBucket = await check({ bucket: awsError('NoSuchBucket') });
    expect(noBucket.status).toMatchObject({ bills: 'failed', settings: 'passed' });
    expect(noBucket.items[1]?.message).toContain('s3://acme-exports does not exist');
    // On 1 January the bills of December are found too.
    const unreadable = await check({ bucket: 'filled' });
    expect(unreadable.items[1]?.message).toContain('missing s3:GetObject');
  });

  it('lists exactly the permissions that are missing', async () => {
    const { items } = await check({
      fail: (op) =>
        op === 'DescribeDBInstances'
          ? awsError('AccessDenied')
          : op === 'ListFunctions'
            ? awsError('AccessDeniedException')
            : op === 'ListRecommendations'
              ? awsError(
                  'AccessDeniedException',
                  'AWS account is not enrolled for recommendations.',
                )
              : op === 'DescribeInstanceInformation'
                ? awsError('ThrottlingException')
                : undefined,
    });
    expect(items[2]).toMatchObject({
      status: 'warning',
      missing: ['lambda:ListFunctions', 'rds:DescribeDBInstances'],
    });
  });

  it('asks only for permissions the template grants', async () => {
    const { items } = await check({
      fail: (op) => (op === 'DescribeRegions' ? undefined : awsError('AccessDenied')),
    });
    const granted: readonly string[] = AWS_ROLE_READ_ACTIONS.scan;
    expect(items[2]?.missing.length).toBeGreaterThan(10);
    for (const permission of items[2]?.missing ?? []) expect(granted).toContain(permission);
  });

  it('fails the settings when nothing can be read, and throws for problems on our side', async () => {
    const denied = await check({ fail: () => awsError('UnauthorizedOperation') });
    expect(denied.status.settings).toBe('failed');
    await expect(check({ role: awsError('CredentialsProviderError') })).rejects.toThrow();
    await expect(check({ fail: () => awsError('TimeoutError') })).rejects.toThrow();
  });
});
