import {
  type GcpConnectionConfig,
  gcpConnectionConfigSchema,
  type Onboarding,
} from '@finops/contracts';
import { DEV_WARNING, PLACEHOLDER, type PlatformIdentity } from './platform.js';

/** Predefined GCP roles granted to CloudOpt. All read-only (jobUser only runs queries we read with). */
export const GCP_ROLES = {
  billingAccount: ['roles/billing.viewer'],
  dataset: ['roles/bigquery.dataViewer'],
  project: ['roles/bigquery.jobUser', 'roles/cloudasset.viewer', 'roles/monitoring.viewer'],
} as const;

function shellScript(c: GcpConnectionConfig, sa: string): string {
  const member = `serviceAccount:${sa}`;
  return `#!/usr/bin/env bash
# CloudOpt read-only access for billing account ${c.billingAccountId} and project ${c.projectId}.
set -euo pipefail

gcloud billing accounts add-iam-policy-binding ${c.billingAccountId} \\
  --member="${member}" --role="${GCP_ROLES.billingAccount[0]}"

bq add-iam-policy-binding --member="${member}" --role="${GCP_ROLES.dataset[0]}" \\
  "${c.projectId}:${c.dataset}"

for role in ${GCP_ROLES.project.join(' ')}; do
  gcloud projects add-iam-policy-binding ${c.projectId} \\
    --member="${member}" --role="$role" --condition=None
done
`;
}

function terraform(c: GcpConnectionConfig, sa: string): string {
  const member = `serviceAccount:${sa}`;
  return `# CloudOpt read-only access for billing account ${c.billingAccountId} and project ${c.projectId}.
locals {
  cloudopt_member = "${member}"
}

resource "google_billing_account_iam_member" "cloudopt_billing_viewer" {
  billing_account_id = "${c.billingAccountId}"
  role               = "${GCP_ROLES.billingAccount[0]}"
  member             = local.cloudopt_member
}

resource "google_bigquery_dataset_iam_member" "cloudopt_billing_export_reader" {
  project    = "${c.projectId}"
  dataset_id = "${c.dataset}"
  role       = "${GCP_ROLES.dataset[0]}"
  member     = local.cloudopt_member
}

resource "google_project_iam_member" "cloudopt_project_read" {
  for_each = toset([${GCP_ROLES.project.map((r) => `"${r}"`).join(', ')}])
  project  = "${c.projectId}"
  role     = each.value
  member   = local.cloudopt_member
}
`;
}

export function gcpOnboarding(config: GcpConnectionConfig, platform: PlatformIdentity): Onboarding {
  const c = gcpConnectionConfigSchema.parse(config);
  const sa = platform.gcpServiceAccount ?? PLACEHOLDER.gcp;
  return {
    provider: 'gcp',
    launchUrl: null,
    warning: platform.gcpServiceAccount ? null : DEV_WARNING,
    steps: [
      `In Billing → Billing export, enable "Detailed usage cost" export to BigQuery dataset ` +
        `${c.projectId}.${c.dataset} for billing account ${c.billingAccountId}.`,
      'Run the gcloud script or apply the Terraform below as someone who can manage IAM on the ' +
        'billing account and project. Both grant read-only roles only.',
      `CloudOpt reads table ${c.projectId}.${c.dataset}.${c.table}. Exports start within a few hours; ` +
        'then use "Sync now".',
    ],
    artifacts: [
      {
        kind: 'shell',
        filename: 'cloudopt-gcp.sh',
        description: 'gcloud and bq commands granting read-only roles',
        content: shellScript(c, sa),
      },
      {
        kind: 'terraform',
        filename: 'cloudopt-gcp.tf',
        description: 'The same grants as Terraform',
        content: terraform(c, sa),
      },
    ],
  };
}
