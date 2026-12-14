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
  exportBucket: s3Bucket,
  exportPrefix: s3Prefix.default('cloudopt/focus'),
  exportRegion: awsRegion.default('us-east-1'),
});
export type AwsConnectionConfig = z.infer<typeof awsConnectionConfigSchema>;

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
  z.object({ provider: z.literal('aws'), name: connectionName, config: awsConnectionConfigSchema }),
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

export const connectionListSchema = z.object({ connections: z.array(connectionSchema) });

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
  artifacts: z.array(onboardingArtifactSchema),
  /** Set when the platform identity is not configured (local dev): templates contain placeholders. */
  warning: z.string().nullable(),
});
export type Onboarding = z.infer<typeof onboardingSchema>;
