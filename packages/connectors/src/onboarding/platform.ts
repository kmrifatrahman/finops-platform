/**
 * The platform's own identities that customers grant read-only access to. Empty in local dev, where
 * templates show placeholders (ADR-017): nothing in the customer's cloud can trust a value we do not have.
 */
export interface PlatformIdentity {
  /** AWS principal allowed to assume customer roles (with the per-connection external ID). */
  awsPrincipalArn?: string | undefined;
  /** Where our CloudFormation template is hosted (S3); enables the one-click link. */
  awsTemplateUrl?: string | undefined;
  /** Multi-tenant Entra app the customer consents to. */
  azureAppClientId?: string | undefined;
  /** Service account customers grant roles to (impersonated through workload identity federation). */
  gcpServiceAccount?: string | undefined;
}

export const PLACEHOLDER = {
  aws: 'arn:aws:iam::000000000000:role/REPLACE-WITH-CLOUDOPT-PLATFORM-ROLE',
  azure: '00000000-0000-0000-0000-000000000000',
  gcp: 'replace-with-cloudopt-platform@example.iam.gserviceaccount.com',
} as const;

export const DEV_WARNING =
  'The CloudOpt platform identity is not configured in this environment, so the templates contain ' +
  'placeholders. They are for review only; do not deploy them until real values are set.';

const AWS_ARN = /^arn:aws:iam::\d{12}:(role|user)\/[\w+=,.@/-]{1,512}$/;
// CloudFormation opens templates only from S3; no query string, so nothing can be smuggled in.
const S3_TEMPLATE =
  /^https:\/\/(?:[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\.)?s3\.[a-z0-9-]+\.amazonaws\.com\/[\w./-]+\.json$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GCP_SA =
  /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;

/** Refuses malformed platform values: they end up inside templates the customer deploys. */
export function checkPlatformIdentity(identity: PlatformIdentity): void {
  if (identity.awsPrincipalArn && !AWS_ARN.test(identity.awsPrincipalArn)) {
    throw new Error('awsPrincipalArn is not a valid IAM role or user ARN');
  }
  if (identity.awsTemplateUrl && !S3_TEMPLATE.test(identity.awsTemplateUrl)) {
    throw new Error('awsTemplateUrl is not the https address of a .json file in S3');
  }
  if (identity.azureAppClientId && !GUID.test(identity.azureAppClientId)) {
    throw new Error('azureAppClientId is not a GUID');
  }
  if (identity.gcpServiceAccount && !GCP_SA.test(identity.gcpServiceAccount)) {
    throw new Error('gcpServiceAccount is not a service account email');
  }
}
