import { type Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { type ClickHouseClient } from '@clickhouse/client';
import { z } from 'zod';

/**
 * Loading billing files into ClickHouse (ADR-020). ClickHouse parses the file itself (CSV with a
 * header row) and maps the columns to FOCUS in SQL, so no file parsing happens in Node. Every load
 * of a slice (tenant, connection, billing period) gets its own load_id:
 *   1. loadBillingFile() inserts the rows under the new load_id (one call per file);
 *   2. finalizeLoad() rebuilds the slice's daily rollup from that load, then deletes older loads.
 * Re-running a period is therefore always safe, and a restated bill replaces the previous one.
 */

export const BILLING_FORMATS = ['focus-csv', 'aws-cur-csv', 'gcp-csv'] as const;
export type BillingFormat = (typeof BILLING_FORMATS)[number];
export const PROVIDER_CODES = ['aws', 'azure', 'gcp'] as const;
export type ProviderCode = (typeof PROVIDER_CODES)[number];

export const loadSliceSchema = z.object({
  tenantId: z.uuid(),
  connectionId: z.uuid(),
  /** First day of the billing month, YYYY-MM-01. */
  billingPeriodStart: z.iso.date().refine((d) => d.endsWith('-01'), 'must be the first of a month'),
});
export type LoadSlice = z.infer<typeof loadSliceSchema>;

export interface LoadFileInput extends LoadSlice {
  loadId: string;
  provider: ProviderCode;
  format: BillingFormat;
  /** Uncompressed CSV with a header row. */
  body: Readable;
}

const sliceParams = (slice: LoadSlice) => {
  const s = loadSliceSchema.parse(slice);
  return { tenant_id: s.tenantId, connection_id: s.connectionId, period: s.billingPeriodStart };
};
const SLICE_WHERE =
  'tenant_id = {tenant_id:UUID} AND connection_id = {connection_id:UUID} AND billing_period_start = {period:Date}';

// Money: an empty cell is zero; anything else must parse, so a malformed file fails the load
// instead of silently becoming 0.
const money = (column: string) =>
  `if(${column} = '', toDecimal128(0, 10), toDecimal128(${column}, 10))`;
const quantity = (column: string) => `if(${column} = '', 0, toFloat64(${column}))`;
const timestamp = (column: string) => `parseDateTime64BestEffort(${column}, 3, 'UTC')`;
// Tags arrive as a JSON object; non-string values are kept as their JSON text.
const tags = (column: string) =>
  `mapFromArrays(
     arrayMap(kv -> kv.1, JSONExtractKeysAndValuesRaw(${column})),
     arrayMap(kv -> if(startsWith(kv.2, '"'), JSONExtractString(kv.2), kv.2), JSONExtractKeysAndValuesRaw(${column})))`;

const TARGET_COLUMNS = [
  'tenant_id',
  'connection_id',
  'billing_period_start',
  'load_id',
  'provider_name',
  'billing_account_id',
  'billing_account_name',
  'sub_account_id',
  'sub_account_name',
  'charge_period_start',
  'charge_period_end',
  'charge_date',
  'charge_category',
  'charge_class',
  'charge_description',
  'pricing_category',
  'commitment_discount_id',
  'commitment_discount_type',
  'service_name',
  'service_category',
  'region_id',
  'availability_zone',
  'resource_id',
  'resource_name',
  'resource_type',
  'sku_id',
  'consumed_quantity',
  'consumed_unit',
  'billing_currency',
  'billed_cost',
  'effective_cost',
  'list_cost',
  'tags',
] as const;

type Mapping = { input: string[]; select: Record<(typeof TARGET_COLUMNS)[number], string> };

const constants = {
  tenant_id: '{tenant_id:UUID}',
  connection_id: '{connection_id:UUID}',
  billing_period_start: '{period:Date}',
  load_id: '{load_id:UUID}',
  provider_name: '{provider:String}',
};

/** AWS (Data Exports, FOCUS 1.0+) and Azure (Cost Management FOCUS export) use FOCUS column names. */
const FOCUS_MAPPING: Mapping = {
  input: [
    'BillingAccountId',
    'BillingAccountName',
    'SubAccountId',
    'SubAccountName',
    'ChargePeriodStart',
    'ChargePeriodEnd',
    'ChargeCategory',
    'ChargeClass',
    'ChargeDescription',
    'PricingCategory',
    'CommitmentDiscountId',
    'CommitmentDiscountType',
    'ServiceName',
    'ServiceCategory',
    'RegionId',
    'AvailabilityZone',
    'ResourceId',
    'ResourceName',
    'ResourceType',
    'SkuId',
    'ConsumedQuantity',
    'ConsumedUnit',
    'BillingCurrency',
    'BilledCost',
    'EffectiveCost',
    'ListCost',
    'Tags',
  ],
  select: {
    ...constants,
    billing_account_id: 'BillingAccountId',
    billing_account_name: 'BillingAccountName',
    sub_account_id: 'SubAccountId',
    sub_account_name: 'SubAccountName',
    charge_period_start: timestamp('ChargePeriodStart'),
    charge_period_end: timestamp('ChargePeriodEnd'),
    charge_date: `toDate(${timestamp('ChargePeriodStart')})`,
    charge_category: 'ChargeCategory',
    charge_class: 'ChargeClass',
    charge_description: 'ChargeDescription',
    pricing_category: 'PricingCategory',
    commitment_discount_id: 'CommitmentDiscountId',
    commitment_discount_type: 'CommitmentDiscountType',
    service_name: 'ServiceName',
    service_category: 'ServiceCategory',
    region_id: 'RegionId',
    availability_zone: 'AvailabilityZone',
    resource_id: 'ResourceId',
    resource_name: 'ResourceName',
    resource_type: 'ResourceType',
    sku_id: 'SkuId',
    consumed_quantity: quantity('ConsumedQuantity'),
    consumed_unit: 'ConsumedUnit',
    billing_currency: 'BillingCurrency',
    billed_cost: money('BilledCost'),
    effective_cost: money('EffectiveCost'),
    list_cost: money('ListCost'),
    tags: tags('Tags'),
  },
};

/**
 * GCP's detailed usage cost export lives in BigQuery; the connector flattens it to these columns
 * (credits summed, labels as a JSON object) and it is mapped to FOCUS here.
 */
const GCP_MAPPING: Mapping = {
  input: [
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
  ],
  select: {
    ...constants,
    billing_account_id: 'billing_account_id',
    billing_account_name: "''",
    sub_account_id: 'project_id',
    sub_account_name: 'project_name',
    charge_period_start: timestamp('usage_start_time'),
    charge_period_end: timestamp('usage_end_time'),
    charge_date: `toDate(${timestamp('usage_start_time')})`,
    charge_category: `multiIf(cost_type = 'tax', 'Tax', cost_type = 'adjustment', 'Adjustment', 'Usage')`,
    charge_class: "''",
    charge_description: 'sku_description',
    pricing_category: "''",
    commitment_discount_id: "''",
    commitment_discount_type: "''",
    service_name: 'service_description',
    service_category: `multiIf(
      service_description IN ('Compute Engine', 'Kubernetes Engine', 'Cloud Run', 'Cloud Functions', 'App Engine'), 'Compute',
      service_description IN ('Cloud Storage', 'Filestore'), 'Storage',
      service_description IN ('Cloud SQL', 'Cloud Spanner', 'Firestore', 'Bigtable', 'Memorystore for Redis'), 'Databases',
      service_description IN ('BigQuery', 'Dataflow', 'Dataproc', 'Pub/Sub'), 'Analytics',
      service_description IN ('Networking', 'Cloud CDN', 'Cloud DNS', 'Cloud Load Balancing'), 'Networking',
      service_description IN ('Cloud Logging', 'Cloud Monitoring'), 'Management and Governance',
      'Other')`,
    region_id: 'location_region',
    availability_zone: 'location_zone',
    resource_id: 'resource_global_name',
    resource_name: 'resource_name',
    resource_type: "''",
    sku_id: 'sku_id',
    consumed_quantity: quantity('usage_amount'),
    consumed_unit: 'usage_unit',
    billing_currency: 'currency',
    billed_cost: money('cost'),
    effective_cost: `${money('cost')} + ${money('credits_amount')}`,
    list_cost: money('cost'),
    tags: tags('labels_json'),
  },
};

// Line types of a Cost and Usage Report that are not usage at a list price.
const CUR_DISCOUNTS =
  "'Credit', 'Refund', 'BundledDiscount', 'DistributorDiscount', 'EdpDiscount', 'PrivateRateDiscount', 'RiVolumeDiscount', 'SavingsPlanNegation'";
const CUR_COMMITMENT_FEES = "'RIFee', 'SavingsPlanUpfrontFee', 'SavingsPlanRecurringFee'";

/**
 * AWS Cost and Usage Report (the export that existed before FOCUS). Billed cost is the unblended
 * cost, which adds up to the invoice. Effective cost spreads commitments over the usage they cover,
 * with AWS's documented amortisation rules; the unused part stays on the fee line. Columns differ
 * per account and month; missing ones are empty. Tags (one column per tag key) are not read yet.
 */
// Discount, fee and tax lines carry only the product code, so the names AWS prints on usage lines are
// filled in here; otherwise a discount would show up as a service of its own.
const CUR_SERVICE_NAMES: Record<string, string> = {
  ACM: 'AWS Certificate Manager',
  AWSCloudFormation: 'AWS CloudFormation',
  AWSCloudTrail: 'AWS CloudTrail',
  AWSConfig: 'AWS Config',
  AWSCostExplorer: 'AWS Cost Explorer',
  AWSDataTransfer: 'AWS Data Transfer',
  AWSGlue: 'AWS Glue',
  AWSLambda: 'AWS Lambda',
  AWSQueueService: 'Amazon Simple Queue Service',
  AWSSecretsManager: 'AWS Secrets Manager',
  AWSSecurityHub: 'AWS Security Hub',
  AmazonCloudFront: 'Amazon CloudFront',
  AmazonCloudWatch: 'AmazonCloudWatch',
  AmazonDynamoDB: 'Amazon DynamoDB',
  AmazonEC2: 'Amazon Elastic Compute Cloud',
  AmazonECR: 'Amazon EC2 Container Registry (ECR)',
  AmazonLightsail: 'Amazon Lightsail',
  AmazonLocationService: 'Amazon Location Service',
  AmazonRDS: 'Amazon Relational Database Service',
  AmazonRegistrar: 'Amazon Registrar',
  AmazonRoute53: 'Amazon Route 53',
  AmazonS3: 'Amazon Simple Storage Service',
  AmazonSES: 'Amazon Simple Email Service',
  AmazonSNS: 'Amazon Simple Notification Service',
  AmazonStates: 'AWS Step Functions',
  AmazonVPC: 'Amazon Virtual Private Cloud',
  PaymentCryptography: 'AWS Payment Cryptography',
  awskms: 'AWS Key Management Service',
};
const sqlList = (values: string[]) => `[${values.map((v) => `'${v}'`).join(', ')}]`;

const AWS_CUR_MAPPING: Mapping = {
  input: [
    'bill/PayerAccountId',
    'lineItem/UsageAccountId',
    'lineItem/LineItemType',
    'lineItem/UsageStartDate',
    'lineItem/UsageEndDate',
    'lineItem/ProductCode',
    'lineItem/AvailabilityZone',
    'lineItem/ResourceId',
    'lineItem/UsageAmount',
    'lineItem/CurrencyCode',
    'lineItem/UnblendedCost',
    'lineItem/LineItemDescription',
    'product/ProductName',
    'product/productFamily',
    'product/region',
    'product/regionCode',
    'product/sku',
    'pricing/publicOnDemandCost',
    'pricing/term',
    'pricing/unit',
    'reservation/EffectiveCost',
    'reservation/ReservationARN',
    'reservation/UnusedAmortizedUpfrontFeeForBillingPeriod',
    'reservation/UnusedRecurringFee',
    'savingsPlan/SavingsPlanARN',
    'savingsPlan/SavingsPlanEffectiveCost',
    'savingsPlan/TotalCommitmentToDate',
    'savingsPlan/UsedCommitment',
  ],
  select: {
    ...constants,
    billing_account_id: '`bill/PayerAccountId`',
    billing_account_name: "''",
    sub_account_id: '`lineItem/UsageAccountId`',
    sub_account_name: "''",
    charge_period_start: timestamp('`lineItem/UsageStartDate`'),
    charge_period_end: timestamp('`lineItem/UsageEndDate`'),
    charge_date: `toDate(${timestamp('`lineItem/UsageStartDate`')})`,
    charge_category: `multiIf(
      \`lineItem/LineItemType\` = 'Tax', 'Tax',
      \`lineItem/LineItemType\` = 'Refund', 'Adjustment',
      \`lineItem/LineItemType\` = 'SavingsPlanNegation', 'Usage',
      \`lineItem/LineItemType\` IN (${CUR_DISCOUNTS}), 'Credit',
      \`lineItem/LineItemType\` = 'Fee' OR \`lineItem/LineItemType\` IN (${CUR_COMMITMENT_FEES}), 'Purchase',
      'Usage')`,
    charge_class: "''",
    charge_description: '`lineItem/LineItemDescription`',
    pricing_category: `multiIf(
      \`lineItem/LineItemType\` IN ('DiscountedUsage', 'SavingsPlanCoveredUsage'), 'Committed',
      \`pricing/term\` = 'Spot', 'Dynamic',
      \`pricing/term\` = 'OnDemand', 'Standard',
      '')`,
    commitment_discount_id:
      "if(`savingsPlan/SavingsPlanARN` != '', `savingsPlan/SavingsPlanARN`, `reservation/ReservationARN`)",
    commitment_discount_type:
      "multiIf(`savingsPlan/SavingsPlanARN` != '', 'Savings Plan', `reservation/ReservationARN` != '', 'Reserved', '')",
    service_name: `if(\`product/ProductName\` != '', \`product/ProductName\`, transform(\`lineItem/ProductCode\`, ${sqlList(Object.keys(CUR_SERVICE_NAMES))}, ${sqlList(Object.values(CUR_SERVICE_NAMES))}, \`lineItem/ProductCode\`))`,
    service_category: `multiIf(
      \`lineItem/ProductCode\` IN ('AmazonEC2', 'AWSLambda', 'AmazonECS', 'AmazonEKS', 'AmazonLightsail', 'AWSElasticBeanstalk'), 'Compute',
      \`lineItem/ProductCode\` IN ('AmazonS3', 'AmazonEFS', 'AmazonFSx', 'AmazonGlacier', 'AWSBackup', 'AmazonECR'), 'Storage',
      \`lineItem/ProductCode\` IN ('AmazonRDS', 'AmazonDynamoDB', 'AmazonElastiCache', 'AmazonDocDB', 'AmazonNeptune'), 'Databases',
      \`lineItem/ProductCode\` IN ('AmazonVPC', 'AmazonRoute53', 'AmazonCloudFront', 'AWSELB', 'AWSDataTransfer', 'AmazonApiGateway'), 'Networking',
      \`lineItem/ProductCode\` IN ('AmazonRedshift', 'AmazonAthena', 'AWSGlue', 'AmazonKinesis', 'AmazonQuickSight'), 'Analytics',
      \`lineItem/ProductCode\` IN ('AmazonCloudWatch', 'AWSCloudTrail', 'AWSConfig', 'AWSCostExplorer', 'AWSSystemsManager'), 'Management and Governance',
      \`lineItem/ProductCode\` IN ('awskms', 'AWSSecretsManager', 'AmazonGuardDuty', 'awswaf', 'AWSSecurityHub'), 'Security',
      'Other')`,
    region_id: "if(`product/regionCode` != '', `product/regionCode`, `product/region`)",
    availability_zone: '`lineItem/AvailabilityZone`',
    resource_id: '`lineItem/ResourceId`',
    resource_name: "''",
    resource_type: '`product/productFamily`',
    sku_id: '`product/sku`',
    consumed_quantity: quantity('`lineItem/UsageAmount`'),
    consumed_unit: '`pricing/unit`',
    billing_currency: '`lineItem/CurrencyCode`',
    billed_cost: money('`lineItem/UnblendedCost`'),
    effective_cost: `multiIf(
      \`lineItem/LineItemType\` = 'DiscountedUsage', ${money('`reservation/EffectiveCost`')},
      \`lineItem/LineItemType\` = 'RIFee', ${money('`reservation/UnusedAmortizedUpfrontFeeForBillingPeriod`')} + ${money('`reservation/UnusedRecurringFee`')},
      \`lineItem/LineItemType\` = 'Fee' AND \`reservation/ReservationARN\` != '', toDecimal128(0, 10),
      \`lineItem/LineItemType\` = 'SavingsPlanCoveredUsage', ${money('`savingsPlan/SavingsPlanEffectiveCost`')},
      \`lineItem/LineItemType\` = 'SavingsPlanRecurringFee', ${money('`savingsPlan/TotalCommitmentToDate`')} - ${money('`savingsPlan/UsedCommitment`')},
      \`lineItem/LineItemType\` IN ('SavingsPlanNegation', 'SavingsPlanUpfrontFee'), toDecimal128(0, 10),
      ${money('`lineItem/UnblendedCost`')})`,
    list_cost: `multiIf(
      \`lineItem/LineItemType\` IN (${CUR_DISCOUNTS}, ${CUR_COMMITMENT_FEES}), toDecimal128(0, 10),
      \`lineItem/LineItemType\` = 'Fee' AND \`reservation/ReservationARN\` != '', toDecimal128(0, 10),
      \`pricing/publicOnDemandCost\` != '', ${money('`pricing/publicOnDemandCost`')},
      ${money('`lineItem/UnblendedCost`')})`,
    tags: "CAST(map(), 'Map(String, String)')",
  },
};

const MAPPINGS: Record<BillingFormat, Mapping> = {
  'focus-csv': FOCUS_MAPPING,
  'aws-cur-csv': AWS_CUR_MAPPING,
  'gcp-csv': GCP_MAPPING,
};

/** The INSERT … SELECT … FROM input() statement for one format (exported for tests). */
export function buildLoadQuery(format: BillingFormat): string {
  const mapping = MAPPINGS[format];
  const structure = mapping.input.map((c) => `\`${c}\` String`).join(', ');
  const select = TARGET_COLUMNS.map((c) => `${mapping.select[c]} AS ${c}`).join(',\n  ');
  return [
    `INSERT INTO focus_line_items (${TARGET_COLUMNS.join(', ')})`,
    `SELECT\n  ${select}`,
    `FROM input('${structure}')`,
    'FORMAT CSVWithNames',
  ].join('\n');
}

/** Streams one billing file into focus_line_items under `loadId`. */
export async function loadBillingFile(ch: ClickHouseClient, input: LoadFileInput): Promise<void> {
  const params = sliceParams(input);
  const result = await ch.exec({
    query: buildLoadQuery(input.format),
    values: input.body,
    query_params: {
      ...params,
      load_id: z.uuid().parse(input.loadId),
      provider: z.enum(PROVIDER_CODES).parse(input.provider),
    },
    clickhouse_settings: {
      // Exports carry many more columns than we keep; missing optional columns become ''.
      input_format_skip_unknown_fields: 1,
      input_format_defaults_for_omitted_fields: 1,
      input_format_with_names_use_header: 1,
      input_format_csv_empty_as_default: 1,
    },
  });
  await finished(result.stream.resume());
}

/**
 * Makes `loadId` the slice's only data: rebuilds the daily rollup from it, then deletes older loads.
 * Returns the number of line items in the load.
 */
export async function finalizeLoad(
  ch: ClickHouseClient,
  slice: LoadSlice,
  loadId: string,
): Promise<number> {
  const query_params = { ...sliceParams(slice), load_id: z.uuid().parse(loadId) };
  const dims = [
    'tenant_id',
    'charge_date',
    'connection_id',
    'billing_period_start',
    'provider_name',
    'billing_account_id',
    'sub_account_id',
    'service_name',
    'service_category',
    'region_id',
    'charge_category',
    'billing_currency',
  ];
  // A DELETE is a synchronous mutation (about a second or more each), so it only runs when there
  // is something to remove: a first load of a month needs none.
  if (await exists(ch, `SELECT 1 FROM cost_daily WHERE ${SLICE_WHERE} LIMIT 1`, query_params)) {
    await ch.command({ query: `DELETE FROM cost_daily WHERE ${SLICE_WHERE}`, query_params });
  }
  await ch.command({
    query: `INSERT INTO cost_daily (${dims.join(', ')}, billed_cost, effective_cost, list_cost)
            SELECT ${dims.join(', ')}, sum(billed_cost), sum(effective_cost), sum(list_cost)
            FROM focus_line_items
            WHERE ${SLICE_WHERE} AND load_id = {load_id:UUID}
            GROUP BY ${dims.join(', ')}`,
    query_params,
  });
  const older = `${SLICE_WHERE} AND load_id != {load_id:UUID}`;
  if (await exists(ch, `SELECT 1 FROM focus_line_items WHERE ${older} LIMIT 1`, query_params)) {
    await ch.command({ query: `DELETE FROM focus_line_items WHERE ${older}`, query_params });
  }
  return countLoadRows(ch, slice, loadId);
}

async function exists(
  ch: ClickHouseClient,
  query: string,
  query_params: Record<string, unknown>,
): Promise<boolean> {
  const result = await ch.query({ query, query_params, format: 'JSONEachRow' });
  return (await result.json()).length > 0;
}

/**
 * Removes every row of a deleted connection (all months, all loads) from the line items and the
 * rollup. Called only for connections Postgres recorded as deleted (connection_purges, ADR-020).
 */
export async function purgeConnectionData(
  ch: ClickHouseClient,
  target: { tenantId: string; connectionId: string },
): Promise<void> {
  const query_params = {
    tenant_id: z.uuid().parse(target.tenantId),
    connection_id: z.uuid().parse(target.connectionId),
  };
  const where = 'tenant_id = {tenant_id:UUID} AND connection_id = {connection_id:UUID}';
  // Rollup first: a crash in between leaves line items without a rollup (invisible to dashboards)
  // rather than costs for a deleted connection; the purge is retried until it completes.
  for (const table of ['cost_daily', 'focus_line_items']) {
    if (await exists(ch, `SELECT 1 FROM ${table} WHERE ${where} LIMIT 1`, query_params)) {
      await ch.command({ query: `DELETE FROM ${table} WHERE ${where}`, query_params });
    }
  }
}

/** Removes a failed load's rows (best effort; the next successful load also removes them). */
export async function discardLoad(
  ch: ClickHouseClient,
  slice: LoadSlice,
  loadId: string,
): Promise<void> {
  await ch.command({
    query: `DELETE FROM focus_line_items WHERE ${SLICE_WHERE} AND load_id = {load_id:UUID}`,
    query_params: { ...sliceParams(slice), load_id: z.uuid().parse(loadId) },
  });
}

export async function countLoadRows(
  ch: ClickHouseClient,
  slice: LoadSlice,
  loadId: string,
): Promise<number> {
  const result = await ch.query({
    query: `SELECT count() AS n FROM focus_line_items WHERE ${SLICE_WHERE} AND load_id = {load_id:UUID}`,
    query_params: { ...sliceParams(slice), load_id: z.uuid().parse(loadId) },
    format: 'JSONEachRow',
  });
  const [row] = await result.json<{ n: string }>();
  return Number(row?.n ?? 0);
}

/**
 * Loads European Central Bank reference rates from the ECB data API's CSV (`format=csvdata`):
 * one row per currency and day, OBS_VALUE = units of CURRENCY per 1 EUR.
 */
export async function loadEcbRates(ch: ClickHouseClient, csv: Readable): Promise<void> {
  const result = await ch.exec({
    query: `INSERT INTO fx_rates (rate_date, currency, units_per_eur)
            SELECT toDate(TIME_PERIOD), CURRENCY, toDecimal64(OBS_VALUE, 8)
            FROM input('CURRENCY String, TIME_PERIOD String, OBS_VALUE String')
            WHERE OBS_VALUE != '' AND match(CURRENCY, '^[A-Z]{3}$')
            FORMAT CSVWithNames`,
    values: csv,
    clickhouse_settings: { input_format_skip_unknown_fields: 1 },
  });
  await finished(result.stream.resume());
}
