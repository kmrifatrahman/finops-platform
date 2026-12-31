import { z } from 'zod';

export const cloudProviderSchema = z.enum(['aws', 'azure', 'gcp']);
export type CloudProvider = z.infer<typeof cloudProviderSchema>;

export const PROVIDER_LABELS: Record<CloudProvider, string> = {
  aws: 'AWS',
  azure: 'Azure',
  gcp: 'Google Cloud',
};

export const connectionStatusSchema = z.enum(['pending', 'healthy', 'error', 'disabled']);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

// Strict formats: these values are written into generated CloudFormation, Bicep, Terraform and
// shell scripts, so anything outside the documented character sets is refused.
const awsAccountId = z.string().regex(/^\d{12}$/, 'AWS account IDs are 12 digits');
const awsRegion = z.string().regex(/^[a-z]{2}(-gov)?-[a-z]+-\d$/, 'e.g. us-east-1');
const s3Bucket = z
  .string()
  .regex(
    /^(?!xn--)(?!.*\.\.)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
    'lowercase letters, digits, dots, hyphens',
  );
// Path segments of letters, digits, _ . - (no leading dot, so no "..").
const s3Prefix = z
  .string()
  .max(200)
  .regex(
    /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/,
    'e.g. finops/focus (letters, digits, _ . -)',
  );
const iamRoleName = z.string().regex(/^[\w+=,.@-]{1,64}$/, 'letters, digits and +=,.@_-');

export const awsConnectionConfigSchema = z.object({
  accountId: awsAccountId,
  roleName: iamRoleName.default('CloudOptReadOnly'),
  /** create: our template makes the bucket and the cost export; existing: the customer has both. */
  exportSetup: z.enum(['create', 'existing']).default('create'),
  exportBucket: s3Bucket,
  exportPrefix: s3Prefix.default('cloudopt/focus'),
  exportRegion: awsRegion.default('us-east-1'),
});
export type AwsConnectionConfig = z.infer<typeof awsConnectionConfigSchema>;

/**
 * A bucket the template creates needs no name from the customer. The random ending keeps it unique:
 * bucket names are shared by all of AWS, and the bucket stays when a stack is deleted.
 */
function withBucketName(config: unknown): unknown {
  if (typeof config !== 'object' || config === null) return config;
  const c = config as Record<string, unknown>;
  if (c.exportBucket || c.exportSetup === 'existing') return config;
  const account = awsAccountId.safeParse(c.accountId).data ?? 'account';
  const ending = globalThis.crypto.randomUUID().slice(0, 8);
  return { ...c, exportBucket: `cloudopt-exports-${account}-${ending}` };
}

export const azureConnectionConfigSchema = z.object({
  directoryTenantId: z.uuid(),
  subscriptionId: z.uuid(),
  storageAccount: z.string().regex(/^[a-z0-9]{3,24}$/, '3–24 lowercase letters and digits'),
  container: z
    .string()
    .regex(/^(?!.*--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, 'lowercase, digits, hyphens'),
  exportDirectory: s3Prefix.default('focus'),
  location: z
    .string()
    .regex(/^[a-z0-9]{3,40}$/, 'e.g. westeurope')
    .default('westeurope'),
});
export type AzureConnectionConfig = z.infer<typeof azureConnectionConfigSchema>;

export const gcpConnectionConfigSchema = z.object({
  billingAccountId: z
    .string()
    .regex(/^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$/, 'format XXXXXX-XXXXXX-XXXXXX'),
  projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'GCP project ID'),
  dataset: z.string().regex(/^[A-Za-z0-9_]{1,1024}$/, 'letters, digits, underscores'),
  /** Detailed usage cost export table, e.g. gcp_billing_export_resource_v1_XXXXXX_XXXXXX_XXXXXX. */
  table: z.string().regex(/^[A-Za-z0-9_]{1,1024}$/, 'letters, digits, underscores'),
});
export type GcpConnectionConfig = z.infer<typeof gcpConnectionConfigSchema>;

const connectionName = z.string().trim().min(2).max(80);

export const createConnectionSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('aws'),
    name: connectionName,
    config: z.preprocess(withBucketName, awsConnectionConfigSchema),
  }),
  z.object({
    provider: z.literal('azure'),
    name: connectionName,
    config: azureConnectionConfigSchema,
  }),
  z.object({ provider: z.literal('gcp'), name: connectionName, config: gcpConnectionConfigSchema }),
]);
export type CreateConnection = z.infer<typeof createConnectionSchema>;

const timestamp = z.iso.datetime({ offset: true });

export const connectionSchema = z.intersection(
  createConnectionSchema,
  z.object({
    id: z.uuid(),
    status: connectionStatusSchema,
    /** AWS only: the external ID the customer's role must require. Not a secret, but tenant-private. */
    externalId: z.string().nullable(),
    lastError: z.string().nullable(),
    lastCheckedAt: timestamp.nullable(),
    lastSyncAt: timestamp.nullable(),
    createdAt: timestamp,
  }),
);
export type Connection = z.infer<typeof connectionSchema>;

/** The provider's own identifier of the connected account. */
export function cloudAccountId(c: CreateConnection): string {
  switch (c.provider) {
    case 'aws':
      return c.config.accountId;
    case 'azure':
      return c.config.subscriptionId;
    case 'gcp':
      return c.config.billingAccountId;
  }
}

export const connectionListSchema = z.object({ connections: z.array(connectionSchema) });

/** API message (409) when the same account would be connected, and its costs counted, twice. */
export const ACCOUNT_ALREADY_CONNECTED = 'This account is already connected in this organisation.';

/** BullMQ queue for connection checks. The check row is written first; the job only names it. */
export const CHECK_QUEUE = 'connection-checks';
export const CHECK_CONNECTION_JOB = 'check-connection';
export const checkConnectionJobSchema = z.object({ connectionId: z.uuid() });
export type CheckConnectionJob = z.infer<typeof checkConnectionJobSchema>;

export const connectionCheckItemSchema = z.object({
  id: z.enum(['access', 'bills', 'settings']),
  /** waiting: nothing is wrong, AWS has not delivered yet; warning: works, but not completely. */
  status: z.enum(['passed', 'waiting', 'warning', 'failed', 'skipped']),
  message: z.string(),
  /** Permissions CloudOpt needs and does not have, e.g. rds:DescribeDBInstances. */
  missing: z.array(z.string()),
});
export type ConnectionCheckItem = z.infer<typeof connectionCheckItemSchema>;

export const connectionCheckSchema = z.object({
  status: z.enum(['queued', 'running', 'done']),
  source: z.enum(['sample', 'cloud']).nullable(),
  /** Started by CloudOpt itself while it waits for the customer to finish the setup. */
  automatic: z.boolean(),
  items: z.array(connectionCheckItemSchema),
  error: z.string().nullable(),
  requestedAt: timestamp,
  finishedAt: timestamp.nullable(),
});
export type ConnectionCheck = z.infer<typeof connectionCheckSchema>;
export const connectionCheckResultSchema = z.object({ check: connectionCheckSchema.nullable() });
export type ConnectionCheckResult = z.infer<typeof connectionCheckResultSchema>;

export const onboardingArtifactSchema = z.object({
  kind: z.enum(['cloudformation', 'bicep', 'terraform', 'shell']),
  filename: z.string(),
  description: z.string(),
  content: z.string(),
});
export type OnboardingArtifact = z.infer<typeof onboardingArtifactSchema>;

export const onboardingSchema = z.object({
  provider: cloudProviderSchema,
  /** Plain-language steps in order. */
  steps: z.array(z.string()),
  /** Opens the customer's cloud console with everything filled in (AWS, once we host the template). */
  launchUrl: z.url().nullable(),
  artifacts: z.array(onboardingArtifactSchema),
  /** Set when the platform identity is not configured (local dev): templates contain placeholders. */
  warning: z.string().nullable(),
});
export type Onboarding = z.infer<typeof onboardingSchema>;
