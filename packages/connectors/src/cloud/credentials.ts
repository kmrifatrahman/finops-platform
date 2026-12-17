import { AssumeRoleCommand, type AssumeRoleCommandOutput } from '@aws-sdk/client-sts';
import {
  ClientAssertionCredential,
  DefaultAzureCredential,
  ManagedIdentityCredential,
  type TokenCredential,
} from '@azure/identity';
import { type AuthClient, GoogleAuth, Impersonated } from 'google-auth-library';

/**
 * Short-lived access to a customer's cloud (ADR-021). Nothing here is stored: tokens live in
 * memory for at most an hour and are fetched again when needed. Connections hold identifiers only.
 *
 * Production: the platform identity (Azure managed identity → AWS role / Entra app / GCP service
 * account, ADR-017) is the root. Development: the standard credential chain of each SDK, so a
 * developer can point INGESTION_SOURCE=cloud at a sandbox with their own login.
 */

const SESSION_SECONDS = 3600;
/** Fetch fresh credentials this long before the old ones expire. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface AwsTemporaryCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiration: Date;
}

/** The part of the STS client we use, so tests can pass a fake. */
export interface StsLike {
  send(command: AssumeRoleCommand): Promise<AssumeRoleCommandOutput>;
}

export function awsRoleArn(accountId: string, roleName: string): string {
  return `arn:aws:iam::${accountId}:role/${roleName}`;
}

/**
 * Credentials for the customer's read-only role, assumed with the connection's own external ID
 * (confused-deputy protection) for one hour, cached until shortly before they expire. Pass the
 * result as `credentials` to an AWS SDK client.
 */
export function awsCustomerCredentials(input: {
  sts: StsLike;
  accountId: string;
  roleName: string;
  externalId: string;
  connectionId: string;
  now?: () => number;
}): () => Promise<AwsTemporaryCredentials> {
  const now = input.now ?? Date.now;
  let cached: AwsTemporaryCredentials | undefined;
  return async () => {
    if (cached && cached.expiration.getTime() - now() > REFRESH_MARGIN_MS) return cached;
    const out = await input.sts.send(
      new AssumeRoleCommand({
        RoleArn: awsRoleArn(input.accountId, input.roleName),
        // Shows up in the customer's CloudTrail, so they can see which connection read what.
        RoleSessionName: `cloudopt-${input.connectionId.slice(0, 8)}`,
        ExternalId: input.externalId,
        DurationSeconds: SESSION_SECONDS,
      }),
    );
    const c = out.Credentials;
    if (!c?.AccessKeyId || !c.SecretAccessKey || !c.SessionToken || !c.Expiration) {
      throw new Error('AWS STS returned no credentials');
    }
    cached = {
      accessKeyId: c.AccessKeyId,
      secretAccessKey: c.SecretAccessKey,
      sessionToken: c.SessionToken,
      expiration: c.Expiration,
    };
    return cached;
  };
}

/**
 * A token credential for the customer's Entra tenant. With a platform app: the multi-tenant app
 * signs in to the customer's tenant using a managed-identity token as its assertion (workload
 * identity federation, no client secret). Without one (development): the developer's own login.
 */
export function azureCustomerCredential(input: {
  directoryTenantId: string;
  platformClientId?: string | undefined;
  /** Managed identity whose token is the app's assertion (production). */
  assertionSource?: TokenCredential;
}): TokenCredential {
  if (!input.platformClientId)
    return new DefaultAzureCredential({ tenantId: input.directoryTenantId });
  const source = input.assertionSource ?? new ManagedIdentityCredential();
  return new ClientAssertionCredential(
    input.directoryTenantId,
    input.platformClientId,
    async () => {
      const token = await source.getToken('api://AzureADTokenExchange/.default');
      if (!token) throw new Error('No managed identity token for the Entra app assertion');
      return token.token;
    },
  );
}

/** Scope for BigQuery jobs; the roles the customer granted keep it read-only. */
export const GCP_SCOPES = ['https://www.googleapis.com/auth/bigquery'];

/**
 * Credentials for reading a customer's BigQuery billing export: CloudOpt's platform service
 * account (which the customer granted read roles to), impersonated for one hour from the source
 * credentials. Without a platform account (development): the developer's own login.
 */
export async function gcpCustomerAuth(input: {
  platformServiceAccount?: string | undefined;
  sourceClient?: () => Promise<AuthClient>;
}): Promise<AuthClient> {
  const source =
    input.sourceClient ??
    (() =>
      new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient());
  if (!input.platformServiceAccount) return source();
  return new Impersonated({
    sourceClient: await source(),
    targetPrincipal: input.platformServiceAccount,
    targetScopes: GCP_SCOPES,
    lifetime: SESSION_SECONDS,
  });
}
