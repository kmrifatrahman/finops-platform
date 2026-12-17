import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  awsConnectionConfigSchema,
  azureConnectionConfigSchema,
  gcpConnectionConfigSchema,
} from '@finops/contracts';
import { csvLine } from './csv.js';
import { type BillingFile, type BillingSource, type SourceConnection } from './types.js';

/**
 * Development billing data (ADR-020). Generates a realistic, repeatable month of daily usage per
 * connection: the same connection, month and day always produce the same file, so syncing twice
 * changes nothing. Days after `now` (UTC) are not generated, like a real export mid-month.
 * Account ids come from the connection; the numbers are invented.
 */

interface SampleResource {
  service: string;
  category: string;
  region: string;
  resourceId: string;
  /** Typical daily cost in the billing currency. */
  daily: number;
  unit: string;
  team: string;
  env: string;
  /** GCP only: credits as a share of cost (negative amounts in the export). */
  creditShare?: number;
}

const AWS_RESOURCES: SampleResource[] = [
  {
    service: 'Amazon Elastic Compute Cloud',
    category: 'Compute',
    region: 'eu-west-1',
    resourceId: 'i-0a1b2c3d4e5f60001',
    daily: 38.4,
    unit: 'Hours',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Amazon Elastic Compute Cloud',
    category: 'Compute',
    region: 'eu-west-1',
    resourceId: 'i-0a1b2c3d4e5f60002',
    daily: 38.4,
    unit: 'Hours',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Amazon Elastic Compute Cloud',
    category: 'Compute',
    region: 'us-east-1',
    resourceId: 'i-0a1b2c3d4e5f60003',
    daily: 9.6,
    unit: 'Hours',
    team: 'data',
    env: 'staging',
  },
  {
    service: 'Amazon Relational Database Service',
    category: 'Databases',
    region: 'eu-west-1',
    resourceId: 'db-prod-orders',
    daily: 52.8,
    unit: 'Hours',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Amazon Simple Storage Service',
    category: 'Storage',
    region: 'eu-west-1',
    resourceId: 'acme-assets',
    daily: 6.2,
    unit: 'GB-Mo',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Amazon Simple Storage Service',
    category: 'Storage',
    region: 'us-east-1',
    resourceId: 'acme-data-lake',
    daily: 14.9,
    unit: 'GB-Mo',
    team: 'data',
    env: 'prod',
  },
  {
    service: 'AWS Lambda',
    category: 'Compute',
    region: 'eu-west-1',
    resourceId: 'orders-webhook',
    daily: 1.3,
    unit: 'Requests',
    team: 'platform',
    env: 'prod',
  },
  {
    service: 'Amazon CloudFront',
    category: 'Networking',
    region: 'global',
    resourceId: 'E2QWRUHAPOMQZL',
    daily: 7.7,
    unit: 'GB',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Amazon CloudWatch',
    category: 'Management and Governance',
    region: 'eu-west-1',
    resourceId: '',
    daily: 3.1,
    unit: 'Metrics',
    team: 'platform',
    env: 'prod',
  },
];

const AZURE_RESOURCES: SampleResource[] = [
  {
    service: 'Virtual Machines',
    category: 'Compute',
    region: 'westeurope',
    resourceId: 'vm-web-01',
    daily: 31.2,
    unit: '1 Hour',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Virtual Machines',
    category: 'Compute',
    region: 'westeurope',
    resourceId: 'vm-web-02',
    daily: 31.2,
    unit: '1 Hour',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Virtual Machines',
    category: 'Compute',
    region: 'northeurope',
    resourceId: 'vm-batch-01',
    daily: 12.5,
    unit: '1 Hour',
    team: 'data',
    env: 'staging',
  },
  {
    service: 'SQL Database',
    category: 'Databases',
    region: 'westeurope',
    resourceId: 'sql-orders',
    daily: 44.0,
    unit: '1 Hour',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Storage',
    category: 'Storage',
    region: 'westeurope',
    resourceId: 'stacmeassets',
    daily: 5.4,
    unit: '1 GB/Month',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Azure App Service',
    category: 'Compute',
    region: 'westeurope',
    resourceId: 'app-api',
    daily: 9.8,
    unit: '1 Hour',
    team: 'platform',
    env: 'prod',
  },
  {
    service: 'Azure Monitor',
    category: 'Management and Governance',
    region: 'westeurope',
    resourceId: 'log-platform',
    daily: 4.6,
    unit: '1 GB',
    team: 'platform',
    env: 'prod',
  },
];

const GCP_RESOURCES: SampleResource[] = [
  {
    service: 'Compute Engine',
    category: 'Compute',
    region: 'europe-west1',
    resourceId: 'vm-api-1',
    daily: 27.6,
    unit: 'seconds',
    team: 'web',
    env: 'prod',
    creditShare: 0.2,
  },
  {
    service: 'Compute Engine',
    category: 'Compute',
    region: 'europe-west1',
    resourceId: 'vm-api-2',
    daily: 27.6,
    unit: 'seconds',
    team: 'web',
    env: 'prod',
    creditShare: 0.2,
  },
  {
    service: 'Kubernetes Engine',
    category: 'Compute',
    region: 'europe-west1',
    resourceId: 'gke-platform',
    daily: 18.9,
    unit: 'seconds',
    team: 'platform',
    env: 'prod',
  },
  {
    service: 'Cloud SQL',
    category: 'Databases',
    region: 'europe-west1',
    resourceId: 'sql-orders',
    daily: 36.3,
    unit: 'seconds',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'Cloud Storage',
    category: 'Storage',
    region: 'europe-west1',
    resourceId: 'acme-assets',
    daily: 4.8,
    unit: 'gibibyte month',
    team: 'web',
    env: 'prod',
  },
  {
    service: 'BigQuery',
    category: 'Analytics',
    region: 'europe-west1',
    resourceId: '',
    daily: 21.4,
    unit: 'tebibytes',
    team: 'data',
    env: 'prod',
  },
];

/** Deterministic pseudo-random numbers in [0, 1) from a string seed (mulberry32). */
export function seededRandom(seed: string): () => number {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Days of the month that have data by `now`: from the 1st up to and including yesterday (UTC). */
export function sampleDays(billingPeriodStart: string, now: Date): string[] {
  const start = new Date(`${billingPeriodStart}T00:00:00Z`);
  const yesterday =
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 86_400_000;
  const days: string[] = [];
  for (
    let d = new Date(start);
    d.getUTCMonth() === start.getUTCMonth();
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    if (d.getTime() > yesterday) break;
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

const money = (n: number) => n.toFixed(6);

/** Daily cost: base × weekday factor × noise (±8%), the same for a given day and resource. */
function dailyCost(connectionId: string, day: string, r: SampleResource): number {
  const rand = seededRandom(`${connectionId}|${day}|${r.resourceId}|${r.service}`);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  const weekend = r.env === 'staging' && (weekday === 0 || weekday === 6) ? 0.35 : 1;
  return r.daily * weekend * (0.92 + rand() * 0.16);
}

const FOCUS_HEADER = [
  'BillingAccountId',
  'BillingAccountName',
  'SubAccountId',
  'SubAccountName',
  'ChargePeriodStart',
  'ChargePeriodEnd',
  'ChargeCategory',
  'ChargeDescription',
  'PricingCategory',
  'ServiceName',
  'ServiceCategory',
  'RegionId',
  'ResourceId',
  'ResourceName',
  'SkuId',
  'ConsumedQuantity',
  'ConsumedUnit',
  'BillingCurrency',
  'BilledCost',
  'EffectiveCost',
  'ListCost',
  'Tags',
];

function focusFile(
  connection: SourceConnection,
  days: string[],
  resources: SampleResource[],
  account: {
    billingId: string;
    billingName: string;
    subId: string;
    subName: string;
    currency: string;
  },
): string {
  const lines = [FOCUS_HEADER.join(',')];
  for (const day of days) {
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();
    for (const r of resources) {
      const cost = dailyCost(connection.id, day, r);
      lines.push(
        csvLine([
          account.billingId,
          account.billingName,
          account.subId,
          account.subName,
          `${day}T00:00:00Z`,
          next,
          'Usage',
          `${r.service} usage`,
          'Standard',
          r.service,
          r.category,
          r.region,
          r.resourceId,
          r.resourceId,
          `${r.service.slice(0, 8).toUpperCase()}-${r.region}`,
          (24).toFixed(2),
          r.unit,
          account.currency,
          money(cost),
          money(cost),
          money(cost * 1.04),
          JSON.stringify({ team: r.team, env: r.env }),
        ]),
      );
    }
  }
  return lines.join('\n') + '\n';
}

const GCP_HEADER = [
  'billing_account_id',
  'project_id',
  'project_name',
  'service_description',
  'sku_id',
  'sku_description',
  'usage_start_time',
  'usage_end_time',
  'location_region',
  'location_zone',
  'cost',
  'credits_amount',
  'currency',
  'usage_amount',
  'usage_unit',
  'cost_type',
  'resource_name',
  'resource_global_name',
  'labels_json',
];

function gcpFile(
  connection: SourceConnection,
  days: string[],
  billingAccountId: string,
  projectId: string,
): string {
  const lines = [GCP_HEADER.join(',')];
  for (const day of days) {
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();
    for (const r of GCP_RESOURCES) {
      const cost = dailyCost(connection.id, day, r);
      lines.push(
        csvLine([
          billingAccountId,
          projectId,
          projectId,
          r.service,
          `${r.service.slice(0, 4).toUpperCase()}-${r.region}`,
          `${r.service} usage`,
          `${day} 00:00:00 UTC`,
          `${next.slice(0, 10)} 00:00:00 UTC`,
          r.region,
          r.region === 'europe-west1' ? 'europe-west1-b' : '',
          money(cost),
          money(-(cost * (r.creditShare ?? 0))),
          'USD',
          (86_400).toString(),
          r.unit,
          'regular',
          r.resourceId,
          r.resourceId ? `//cloud.google.com/projects/${projectId}/resources/${r.resourceId}` : '',
          JSON.stringify({ team: r.team, env: r.env }),
        ]),
      );
    }
  }
  return lines.join('\n') + '\n';
}

const fileName = (provider: string, period: string) =>
  `sample-${provider}-${period.slice(0, 7)}.csv`;

export function createSampleSource(options: { now?: () => Date } = {}): BillingSource {
  const now = options.now ?? (() => new Date());
  return {
    kind: 'sample',
    // Wrapped in a promise so an invalid config becomes a rejected promise, like a real source.
    listFiles: (connection, billingPeriodStart) =>
      Promise.resolve().then(() => buildFiles(connection, billingPeriodStart, now())),
  };
}

function buildFiles(
  connection: SourceConnection,
  billingPeriodStart: string,
  now: Date,
): BillingFile[] {
  const days = sampleDays(billingPeriodStart, now);
  let body: string;
  let format: BillingFile['format'] = 'focus-csv';
  switch (connection.provider) {
    case 'aws': {
      const c = awsConnectionConfigSchema.parse(connection.config);
      body = focusFile(connection, days, AWS_RESOURCES, {
        billingId: c.accountId,
        billingName: 'Sample payer account',
        subId: c.accountId,
        subName: 'Sample account',
        currency: 'USD',
      });
      break;
    }
    case 'azure': {
      const c = azureConnectionConfigSchema.parse(connection.config);
      body = focusFile(connection, days, AZURE_RESOURCES, {
        billingId: c.directoryTenantId,
        billingName: 'Sample billing account',
        subId: c.subscriptionId,
        subName: 'Sample subscription',
        currency: 'EUR',
      });
      break;
    }
    case 'gcp': {
      const c = gcpConnectionConfigSchema.parse(connection.config);
      format = 'gcp-csv';
      body = gcpFile(connection, days, c.billingAccountId, c.projectId);
      break;
    }
  }
  return [
    {
      name: fileName(connection.provider, billingPeriodStart),
      format,
      compression: 'none',
      open: () => Promise.resolve(Readable.from([body])),
    },
  ];
}
