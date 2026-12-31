import { Readable } from 'node:stream';
import {
  GetObjectCommand,
  type GetObjectCommandOutput,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  S3Client,
} from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { type AwsConnectionConfig, awsConnectionConfigSchema } from '@finops/contracts';
import { z } from 'zod';
import {
  type BillingFile,
  BillingSourceError,
  MAX_BILLING_FILE_BYTES,
  type SourceConnection,
} from '../billing/types.js';
import { awsRoleArn } from '../onboarding/aws.js';
import { curManifestKey, curManifestSchema } from './aws-cur.js';
import { readOnlyClient } from './aws-guard.js';
import { awsCustomerCredentials } from './credentials.js';
import { compressionOf, safeFileName } from './files.js';

/** The S3 calls the reader makes (an S3Client in production, a fake in unit tests). */
export interface S3Like {
  send(command: ListObjectsV2Command): Promise<ListObjectsV2CommandOutput>;
  send(command: GetObjectCommand): Promise<GetObjectCommandOutput>;
}

export interface AwsAccess {
  s3: S3Like;
  /** Resolves the customer-role credentials (assumes the role); called first to report trust problems. */
  credentials: () => Promise<unknown>;
}

/** Production access: the customer's role, assumed with the connection's external ID. */
export function awsAccess(connection: SourceConnection, config: AwsConnectionConfig): AwsAccess {
  if (!connection.externalId) throw new Error('AWS connection without an external ID');
  const credentials = awsCustomerCredentials({
    sts: readOnlyClient(new STSClient({ region: config.exportRegion })),
    roleArn: awsRoleArn(config),
    externalId: connection.externalId,
    connectionId: connection.id,
  });
  const s3 = readOnlyClient(new S3Client({ region: config.exportRegion, credentials }));
  return { s3, credentials };
}

/**
 * Development only (AWS_ACCESS_MODE=login): reads with the developer's own AWS login instead of the
 * customer role, for an account that has no CloudOpt role yet. The login must belong to the
 * connection's account, and only read operations can be sent (readOnlyClient).
 */
export function awsLoginAccess(
  _connection: SourceConnection,
  config: AwsConnectionConfig,
): AwsAccess {
  const sts = readOnlyClient(new STSClient({ region: config.exportRegion }));
  return {
    s3: readOnlyClient(new S3Client({ region: config.exportRegion })),
    credentials: async () => {
      let account: string | undefined;
      try {
        account = (await sts.send(new GetCallerIdentityCommand({}))).Account;
      } catch (error) {
        throw awsLoginError(error);
      }
      checkLoginAccount(account, config);
    },
  };
}

export function awsLoginError(error: unknown): unknown {
  if (!/Credentials|Token|Expired|Unauthorized/i.test(awsErrorName(error))) return error;
  return new BillingSourceError(
    'The AWS login on this computer is missing or has expired. Sign in again with "aws login", then try again.',
    { cause: error },
  );
}

export function checkLoginAccount(account: string | undefined, config: AwsConnectionConfig): void {
  if (account === config.accountId) return;
  throw new BillingSourceError(
    `The AWS login on this computer does not belong to account ${config.accountId}. Sign in to that account, or correct the connection's account ID.`,
  );
}

const manifestSchema = z.object({ dataFiles: z.array(z.string()).max(10_000) });
const MAX_KEYS_SCANNED = 100_000;

export function awsErrorName(error: unknown): string {
  if (!(error instanceof Error)) return '';
  const code = (error as { Code?: unknown }).Code;
  return typeof code === 'string' ? code : error.name;
}

/** Turns AWS errors into messages that name what the customer has to fix; others pass through. */
export function awsSourceError(
  error: unknown,
  step: 'assume-role' | 'list' | 'read',
  config: AwsConnectionConfig,
): unknown {
  if (error instanceof BillingSourceError) return error;
  const name = awsErrorName(error);
  const role = awsRoleArn(config);
  const bucket = `s3://${config.exportBucket}`;
  if (step === 'assume-role' && /AccessDenied|InvalidClientTokenId|ExpiredToken/.test(name)) {
    return new BillingSourceError(
      `CloudOpt cannot take on the role ${role}. Check that the CloudOpt CloudFormation stack is deployed in account ${config.accountId} and was created from this connection's template (its external ID must match).`,
      { cause: error },
    );
  }
  if (name === 'NoSuchBucket') {
    return new BillingSourceError(`The export bucket ${bucket} does not exist.`, { cause: error });
  }
  if (/PermanentRedirect|AuthorizationHeaderMalformed|IllegalLocationConstraint/.test(name)) {
    return new BillingSourceError(
      `The export bucket ${bucket} is not in ${config.exportRegion}. Set the connection's export region to the bucket's region.`,
      { cause: error },
    );
  }
  if (name === 'AccessDenied' || name === 'Forbidden') {
    const permission = step === 'read' ? 's3:GetObject' : 's3:ListBucket';
    return new BillingSourceError(
      `The CloudOpt role cannot ${step === 'read' ? 'read files in' : 'list'} ${bucket} (missing ${permission}). Redeploy the CloudOpt CloudFormation template for this connection. If the bucket is encrypted with your own KMS key, allow the role to decrypt with it.`,
      { cause: error },
    );
  }
  return error;
}

/**
 * Reads the customer's cost export from their bucket: AWS Data Exports (FOCUS 1.0, CSV gzip) or,
 * where there is none, an existing Cost and Usage Report (aws-cur.ts). Both write a manifest per
 * billing month listing the current data files; we take the newest manifest and read exactly the
 * files it lists (older files of a restated month are ignored).
 */
export function createAwsBillingReader(
  access: (connection: SourceConnection, config: AwsConnectionConfig) => AwsAccess = awsAccess,
) {
  return {
    async listFiles(
      connection: SourceConnection,
      billingPeriodStart: string,
    ): Promise<BillingFile[]> {
      const config = awsConnectionConfigSchema.parse(connection.config);
      const { s3, credentials } = access(connection, config);
      try {
        await credentials();
      } catch (error) {
        throw awsSourceError(error, 'assume-role', config);
      }
      const prefix = `${config.exportPrefix.replace(/\/+$/, '')}/`;
      const where = `s3://${config.exportBucket}/${prefix}`;
      const month = billingPeriodStart.slice(0, 7);
      const manifestKey = new RegExp(
        `^${escapeRegExp(prefix)}([^/]+)/metadata/BILLING_PERIOD=${month}/(?:[^/]+/)?[^/]+-Manifest\\.json$`,
      );

      // Find the newest manifest for the month, per export.
      const newest = new Map<string, { key: string; modified: number }>();
      const curManifest = curManifestKey(prefix, billingPeriodStart);
      const curReports = new Map<string, string>();
      let token: string | undefined;
      let scanned = 0;
      do {
        let page: ListObjectsV2CommandOutput;
        try {
          page = await s3.send(
            new ListObjectsV2Command({
              Bucket: config.exportBucket,
              Prefix: prefix,
              ContinuationToken: token,
            }),
          );
        } catch (error) {
          throw awsSourceError(error, 'list', config);
        }
        for (const object of page.Contents ?? []) {
          if (!object.Key) continue;
          const cur = curManifest.exec(object.Key);
          if (cur?.[1]) curReports.set(cur[1], object.Key);
          const match = manifestKey.exec(object.Key);
          if (!match?.[1]) continue;
          const modified = object.LastModified?.getTime() ?? 0;
          const current = newest.get(match[1]);
          if (!current || modified > current.modified) {
            newest.set(match[1], { key: object.Key, modified });
          }
        }
        scanned += page.KeyCount ?? page.Contents?.length ?? 0;
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token && scanned < MAX_KEYS_SCANNED);

      // A FOCUS export wins over an older report: both hold the same costs, so never read both.
      const found = newest.size > 0 ? [...newest.keys()] : [...curReports.keys()];
      if (found.length === 0) return []; // nothing delivered for this month (yet)
      if (found.length > 1) {
        throw new BillingSourceError(
          `Several cost exports (${found.join(', ')}) deliver to ${where}. Keep one export there, or give each its own prefix, so costs are not counted twice.`,
        );
      }
      const used = new Set<string>();
      const file = (key: string, format: BillingFile['format']): BillingFile => ({
        name: safeFileName(key, used),
        format,
        compression: compressionOf(key, where),
        open: () => openObject(s3, config, key),
      });

      const [curKey] = curReports.values();
      if (newest.size === 0 && curKey) {
        const report = curManifestSchema.safeParse(parseJson(await readText(s3, config, curKey)));
        if (!report.success) {
          throw new BillingSourceError(
            `The report manifest ${curKey} in ${where} could not be read.`,
          );
        }
        const { bucket, reportKeys } = report.data;
        return reportKeys.map((key) =>
          file(
            keyInExport(`s3://${bucket}/${key}`, config.exportBucket, prefix, where),
            'aws-cur-csv',
          ),
        );
      }
      const [manifest] = newest.values();
      if (!manifest) return [];
      const parsed = manifestSchema.safeParse(parseJson(await readText(s3, config, manifest.key)));
      if (!parsed.success) {
        throw new BillingSourceError(
          `The export manifest ${manifest.key} in ${where} could not be read.`,
        );
      }

      return parsed.data.dataFiles.map((uri) =>
        file(keyInExport(uri, config.exportBucket, prefix, where), 'focus-csv'),
      );
    },
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // refused by the schema, with a message naming the file
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Only files inside the connection's own bucket and prefix are read, whatever a manifest says. */
function keyInExport(uri: string, bucket: string, prefix: string, where: string): string {
  const match = /^s3:\/\/([^/]+)\/(.+)$/.exec(uri);
  const key = match?.[2] ?? '';
  if (match?.[1] !== bucket || !key.startsWith(prefix) || key.includes('..')) {
    throw new BillingSourceError(
      `The export manifest in ${where} points outside the export location.`,
    );
  }
  return key;
}

async function getObject(s3: S3Like, config: AwsConnectionConfig, key: string) {
  try {
    return await s3.send(new GetObjectCommand({ Bucket: config.exportBucket, Key: key }));
  } catch (error) {
    throw awsSourceError(error, 'read', config);
  }
}

async function openObject(s3: S3Like, config: AwsConnectionConfig, key: string): Promise<Readable> {
  const out = await getObject(s3, config, key);
  if ((out.ContentLength ?? 0) > MAX_BILLING_FILE_BYTES) {
    throw new BillingSourceError(
      `The export file ${key.split('/').pop() ?? key} is larger than CloudOpt accepts (5 GB).`,
    );
  }
  if (!(out.Body instanceof Readable)) throw new Error(`S3 returned no body for ${key}`);
  return out.Body;
}

async function readText(s3: S3Like, config: AwsConnectionConfig, key: string): Promise<string> {
  const body = await openObject(s3, config, key);
  let text = '';
  for await (const chunk of body) {
    text += String(chunk);
    if (text.length > 10_000_000)
      throw new BillingSourceError(`The export manifest ${key} is too large.`);
  }
  return text;
}
