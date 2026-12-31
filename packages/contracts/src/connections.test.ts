import { describe, expect, it } from 'vitest';
import { createConnectionSchema } from './connections.js';

const aws = {
  provider: 'aws',
  name: 'Production',
  config: { accountId: '123456789012', exportBucket: 'acme-cost-exports' },
};

describe('createConnectionSchema', () => {
  it('accepts a minimal AWS connection and fills defaults', () => {
    const parsed = createConnectionSchema.parse(aws);
    expect(parsed.config).toMatchObject({
      roleName: 'CloudOptReadOnly',
      exportPrefix: 'cloudopt/focus',
      exportRegion: 'us-east-1',
    });
  });

  it('names the bucket itself when the template creates it, differently every time', () => {
    const bucket = () =>
      createConnectionSchema.parse({ ...aws, config: { accountId: '123456789012' } }).config;
    expect(bucket()).toMatchObject({
      exportSetup: 'create',
      exportBucket: expect.stringMatching(/^cloudopt-exports-123456789012-[0-9a-f]{8}$/) as string,
    });
    expect(bucket()).not.toEqual(bucket());
  });

  it('asks for the bucket when the customer already has an export', () => {
    const config = { accountId: '123456789012', exportSetup: 'existing' };
    const result = createConnectionSchema.safeParse({ ...aws, config });
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['config.exportBucket']);
  });

  it.each([
    ['account id', { accountId: '1234' }],
    ['bucket with shell characters', { exportBucket: 'bucket;rm -rf' }],
    ['prefix with quotes', { exportPrefix: "a'b" }],
    ['prefix with glob or subshell', { exportPrefix: 'a/*/$(id)' }],
    ['prefix with traversal', { exportPrefix: '../etc' }],
    ['role name with spaces', { roleName: 'my role' }],
  ])('rejects a bad AWS %s', (_, patch) => {
    expect(
      createConnectionSchema.safeParse({ ...aws, config: { ...aws.config, ...patch } }).success,
    ).toBe(false);
  });

  it('validates Azure and GCP identifiers', () => {
    expect(
      createConnectionSchema.safeParse({
        provider: 'azure',
        name: 'Azure prod',
        config: {
          directoryTenantId: '7f0c3c1e-4c1a-4e7e-9a51-1d2f3c4b5a61',
          subscriptionId: '1a2b3c4d-1111-4222-8333-444455556666',
          storageAccount: 'acmecostexports',
          container: 'exports',
        },
      }).success,
    ).toBe(true);
    expect(
      createConnectionSchema.safeParse({
        provider: 'gcp',
        name: 'GCP',
        config: {
          billingAccountId: '01ABCD-23EF45-6789AB',
          projectId: 'acme-billing',
          dataset: 'billing_export',
          table: 'gcp_billing_export_resource_v1_01ABCD_23EF45_6789AB',
        },
      }).success,
    ).toBe(true);
    expect(
      createConnectionSchema.safeParse({
        provider: 'gcp',
        name: 'GCP',
        config: { billingAccountId: 'x', projectId: 'P', dataset: 'a-b', table: 't' },
      }).success,
    ).toBe(false);
  });
});
