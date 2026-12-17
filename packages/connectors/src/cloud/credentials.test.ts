import { type AssumeRoleCommand, type AssumeRoleCommandOutput } from '@aws-sdk/client-sts';
import { ClientAssertionCredential, DefaultAzureCredential } from '@azure/identity';
import { Impersonated, OAuth2Client } from 'google-auth-library';
import { describe, expect, it, vi } from 'vitest';
import { awsCustomerCredentials, azureCustomerCredential, gcpCustomerAuth } from './credentials.js';

const CONNECTION = 'c0000000-0000-4000-8000-0000000000a1';

function fakeSts(expiresInMs: number, now: () => number) {
  let n = 0;
  return {
    send: vi.fn<(command: AssumeRoleCommand) => Promise<AssumeRoleCommandOutput>>(() => {
      n += 1;
      return Promise.resolve({
        Credentials: {
          AccessKeyId: `AKIA-TEST-${String(n)}`,
          SecretAccessKey: 'test-secret',
          SessionToken: 'test-token',
          Expiration: new Date(now() + expiresInMs),
        },
        $metadata: {},
      });
    }),
  };
}

describe('awsCustomerCredentials', () => {
  it("assumes the customer's role with the connection's external ID, for one hour", async () => {
    const t = 0;
    const sts = fakeSts(3_600_000, () => t);
    const get = awsCustomerCredentials({
      sts,
      accountId: '111122223333',
      roleName: 'CloudOptReadOnly',
      externalId: 'ext-123',
      connectionId: CONNECTION,
      now: () => t,
    });
    expect((await get()).accessKeyId).toBe('AKIA-TEST-1');
    expect(sts.send.mock.calls[0]?.[0].input).toEqual({
      RoleArn: 'arn:aws:iam::111122223333:role/CloudOptReadOnly',
      RoleSessionName: 'cloudopt-c0000000',
      ExternalId: 'ext-123',
      DurationSeconds: 3600,
    });
  });

  it('reuses the credentials until five minutes before they expire', async () => {
    let t = 0;
    const sts = fakeSts(3_600_000, () => t);
    const get = awsCustomerCredentials({
      sts,
      accountId: '111122223333',
      roleName: 'CloudOptReadOnly',
      externalId: 'ext-123',
      connectionId: CONNECTION,
      now: () => t,
    });
    await get();
    t = 54 * 60_000;
    expect((await get()).accessKeyId).toBe('AKIA-TEST-1');
    t = 56 * 60_000;
    expect((await get()).accessKeyId).toBe('AKIA-TEST-2');
    expect(sts.send).toHaveBeenCalledTimes(2);
  });

  it('fails clearly when STS returns no credentials', async () => {
    const get = awsCustomerCredentials({
      sts: { send: vi.fn().mockResolvedValue({ $metadata: {} }) },
      accountId: '111122223333',
      roleName: 'r',
      externalId: 'e',
      connectionId: CONNECTION,
    });
    await expect(get()).rejects.toThrow('AWS STS returned no credentials');
  });
});

describe('azureCustomerCredential', () => {
  const tenant = '6f0c1b9e-3c2a-4d7e-9a51-2b8f3c4d5e6f';

  it("signs in to the customer's tenant as the platform app, with a managed identity assertion", () => {
    const source = {
      getToken: vi.fn().mockResolvedValue({ token: 'mi-token', expiresOnTimestamp: 0 }),
    };
    const credential = azureCustomerCredential({
      directoryTenantId: tenant,
      platformClientId: '11111111-2222-4333-8444-555555555555',
      assertionSource: source,
    });
    expect(credential).toBeInstanceOf(ClientAssertionCredential);
  });

  it("uses the developer's own login when no platform app is configured", () => {
    expect(azureCustomerCredential({ directoryTenantId: tenant })).toBeInstanceOf(
      DefaultAzureCredential,
    );
  });
});

describe('gcpCustomerAuth', () => {
  it('impersonates the platform service account from the source credentials', async () => {
    const source = new OAuth2Client();
    const auth = await gcpCustomerAuth({
      platformServiceAccount: 'cloudopt-reader@cloudopt-prod.iam.gserviceaccount.com',
      sourceClient: () => Promise.resolve(source),
    });
    if (!(auth instanceof Impersonated)) throw new Error('expected impersonated credentials');
    expect(auth.getTargetPrincipal()).toBe('cloudopt-reader@cloudopt-prod.iam.gserviceaccount.com');
  });

  it("uses the developer's own login when no platform account is configured", async () => {
    const source = new OAuth2Client();
    expect(await gcpCustomerAuth({ sourceClient: () => Promise.resolve(source) })).toBe(source);
  });
});
