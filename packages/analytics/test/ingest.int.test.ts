import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type BillingFormat,
  discardLoad,
  finalizeLoad,
  type LoadSlice,
  loadBillingFile,
  loadEcbRates,
  purgeConnectionData,
} from '../src/ingest.js';
import { connectionResourceCosts } from '../src/resource-costs.js';
import { runTenantQuery } from '../src/tenant-query.js';
import { startClickHouse, type TestClickHouse } from './clickhouse.js';

const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';
const AWS_CONN = 'c0000000-0000-4000-8000-0000000000a1';
const GCP_CONN = 'c0000000-0000-4000-8000-0000000000a2';
const B_CONN = 'c0000000-0000-4000-8000-0000000000b1';

let ch: TestClickHouse;

beforeAll(async () => {
  ch = await startClickHouse();
});
afterAll(async () => {
  await ch.close();
});

const csv = (lines: string[]) => Readable.from([lines.join('\n') + '\n']);

// AWS-style FOCUS export: a column we do not keep (x_Discounts), an empty optional cell, a cost in
// scientific notation and tags as JSON (one numeric value).
const awsFocus = (ec2Cost: string) =>
  csv([
    'BillingAccountId,BillingAccountName,SubAccountId,ChargePeriodStart,ChargePeriodEnd,ChargeCategory,ServiceName,ServiceCategory,RegionId,ResourceId,BillingCurrency,BilledCost,EffectiveCost,ListCost,ConsumedQuantity,Tags,x_Discounts',
    `111111111111,Acme,111111111111,2026-11-03T00:00:00Z,2026-11-03T01:00:00Z,Usage,Amazon EC2,Compute,eu-west-1,i-0abc,USD,${ec2Cost},${ec2Cost},12.5,1,"{""team"":""web"",""cost-centre"":42}",ignored`,
    '111111111111,Acme,111111111111,2026-11-03T00:00:00Z,2026-11-03T01:00:00Z,Usage,Amazon S3,Storage,eu-west-1,my-bucket,USD,2.5e-1,0.25,0.25,,,ignored',
    '111111111111,Acme,111111111111,2026-11-04T00:00:00Z,2026-11-04T01:00:00Z,Tax,Tax,Other,,,USD,1.75,1.75,1.75,,,ignored',
  ]);

const slice = (tenantId: string, connectionId: string): LoadSlice => ({
  tenantId,
  connectionId,
  billingPeriodStart: '2026-11-01',
});

async function load(s: LoadSlice, body: Readable, format: BillingFormat = 'focus-csv') {
  const loadId = randomUUID();
  await loadBillingFile(ch.ingest, {
    ...s,
    loadId,
    provider: format === 'gcp-csv' ? 'gcp' : 'aws',
    format,
    body,
  });
  return { loadId, rows: await finalizeLoad(ch.ingest, s, loadId) };
}

const totals = async (tenantId: string, connectionId?: string) => {
  const rows = await runTenantQuery(ch.reader, {
    tenantId,
    table: 'cost_daily',
    groupBy: [],
    measures: ['billed_cost', 'effective_cost'],
    from: '2026-11-01',
    to: '2026-11-30',
    ...(connectionId ? { filters: { connection_id: [connectionId] } } : {}),
  });
  return { billed: Number(rows[0]?.billed_cost), effective: Number(rows[0]?.effective_cost) };
};

describe('loading a FOCUS export', () => {
  it('maps the columns, keeps tags and builds the daily rollup', async () => {
    const result = await load(slice(A, AWS_CONN), awsFocus('10.0000000001'));
    expect(result.rows).toBe(3);

    const lines = await ch.admin
      .query({
        query: `SELECT provider_name, service_name, charge_date, toString(billed_cost) AS billed_cost, tags, sub_account_id, charge_category
                FROM focus_line_items WHERE connection_id = {c:UUID} ORDER BY service_name`,
        query_params: { c: AWS_CONN },
        format: 'JSONEachRow',
      })
      .then((r) => r.json<Record<string, unknown>>());
    expect(lines).toEqual([
      expect.objectContaining({
        service_name: 'Amazon EC2',
        provider_name: 'aws',
        charge_date: '2026-11-03',
        billed_cost: '10.0000000001',
        tags: { team: 'web', 'cost-centre': '42' },
        sub_account_id: '111111111111',
      }),
      expect.objectContaining({ service_name: 'Amazon S3', billed_cost: '0.25', tags: {} }),
      expect.objectContaining({ service_name: 'Tax', charge_category: 'Tax' }),
    ]);
    expect((await totals(A)).billed).toBeCloseTo(12.0000000001, 9);
  });

  it('replaces a restated period instead of adding to it', async () => {
    const before = await totals(A, AWS_CONN);
    const result = await load(slice(A, AWS_CONN), awsFocus('20'));
    expect(result.rows).toBe(3);
    const after = await totals(A, AWS_CONN);
    expect(after.billed).toBeCloseTo(before.billed + 10 - 0.0000000001, 6);

    const loads = await ch.admin
      .query({
        query: 'SELECT DISTINCT load_id FROM focus_line_items WHERE connection_id = {c:UUID}',
        query_params: { c: AWS_CONN },
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ load_id: string }>());
    expect(loads).toEqual([{ load_id: result.loadId }]);
  });

  it('loading the same file twice gives the same totals', async () => {
    await load(slice(A, AWS_CONN), awsFocus('20'));
    const once = await totals(A, AWS_CONN);
    await load(slice(A, AWS_CONN), awsFocus('20'));
    expect(await totals(A, AWS_CONN)).toEqual(once);
  });

  it("does not touch another tenant's or connection's data", async () => {
    await load(slice(B, B_CONN), awsFocus('500'));
    const aBefore = await totals(A);
    await load(slice(B, B_CONN), awsFocus('600'));
    expect(await totals(A)).toEqual(aBefore);
    expect((await totals(B)).billed).toBeCloseTo(600 + 0.25 + 1.75, 6);
  });

  it('a malformed cost fails the load, and the partial load can be discarded', async () => {
    const s = slice(A, AWS_CONN);
    const before = await totals(A, AWS_CONN);
    const loadId = randomUUID();
    await expect(
      loadBillingFile(ch.ingest, {
        ...s,
        loadId,
        provider: 'aws',
        format: 'focus-csv',
        body: awsFocus('not-a-number'),
      }),
    ).rejects.toThrow();
    await discardLoad(ch.ingest, s, loadId);
    expect(await totals(A, AWS_CONN)).toEqual(before);
  });
});

describe('purging a deleted connection', () => {
  it("removes all of that connection's data and nothing else", async () => {
    const gone = 'c0000000-0000-4000-8000-0000000000a9';
    await load(slice(A, gone), awsFocus('70'));
    await load({ ...slice(A, gone), billingPeriodStart: '2026-10-01' }, awsFocus('80'));
    const keptA = await totals(A, AWS_CONN);
    const keptB = await totals(B);
    expect((await totals(A, gone)).billed).toBeGreaterThan(0);

    await purgeConnectionData(ch.ingest, { tenantId: A, connectionId: gone });

    for (const table of ['focus_line_items', 'cost_daily']) {
      const result = await ch.admin.query({
        query: `SELECT count() AS n FROM ${table} WHERE connection_id = {c:UUID}`,
        query_params: { c: gone },
        format: 'JSONEachRow',
      });
      expect(await result.json()).toEqual([{ n: 0 }]);
    }
    expect(await totals(A, AWS_CONN)).toEqual(keptA);
    expect(await totals(B)).toEqual(keptB);
    // Purging again (a retried job) is harmless.
    await purgeConnectionData(ch.ingest, { tenantId: A, connectionId: gone });
  });

  it("needs the right tenant: another tenant's id purges nothing", async () => {
    const before = await totals(B, B_CONN);
    await purgeConnectionData(ch.ingest, { tenantId: A, connectionId: B_CONN });
    expect(await totals(B, B_CONN)).toEqual(before);
  });
});

describe('loading a GCP billing export', () => {
  it('maps projects, services and credits to FOCUS', async () => {
    const body = csv([
      'billing_account_id,project_id,project_name,service_description,sku_id,sku_description,usage_start_time,usage_end_time,location_region,location_zone,cost,credits_amount,currency,usage_amount,usage_unit,cost_type,resource_name,resource_global_name,labels_json',
      '01ABCD-234567-89EFGH,shop-prod,Shop,Compute Engine,6B8F-E63D-832B,N2 Instance Core,2026-11-05 00:00:00 UTC,2026-11-05 01:00:00 UTC,europe-west1,europe-west1-b,8.00,-2.00,EUR,3600,seconds,regular,vm-1,//compute.googleapis.com/projects/shop-prod/zones/europe-west1-b/instances/vm-1,"{""env"":""prod""}"',
      '01ABCD-234567-89EFGH,shop-prod,Shop,Cloud Storage,E5F0-6A5D-7BAD,Standard Storage,2026-11-05 00:00:00 UTC,2026-11-06 00:00:00 UTC,europe-west1,,1.50,0,EUR,10,gibibyte month,regular,,,{}',
    ]);
    expect((await load(slice(A, GCP_CONN), body, 'gcp-csv')).rows).toBe(2);

    const lines = await ch.admin
      .query({
        query: `SELECT service_name, service_category, sub_account_id, toString(billed_cost) AS billed_cost,
                       toString(effective_cost) AS effective_cost, billing_currency, tags
                FROM focus_line_items WHERE connection_id = {c:UUID} ORDER BY service_name`,
        query_params: { c: GCP_CONN },
        format: 'JSONEachRow',
      })
      .then((r) => r.json<Record<string, unknown>>());
    expect(lines).toEqual([
      {
        service_name: 'Cloud Storage',
        service_category: 'Storage',
        sub_account_id: 'shop-prod',
        billed_cost: '1.5',
        effective_cost: '1.5',
        billing_currency: 'EUR',
        tags: {},
      },
      {
        service_name: 'Compute Engine',
        service_category: 'Compute',
        sub_account_id: 'shop-prod',
        billed_cost: '8',
        effective_cost: '6',
        billing_currency: 'EUR',
        tags: { env: 'prod' },
      },
    ]);
  });
});

describe('exchange rates', () => {
  it('loads ECB reference rates from the data API CSV', async () => {
    const body = csv([
      'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,TITLE',
      'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-03,1.0842,"US dollar/Euro, ECB reference"',
      'EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2026-11-03,0.8571,UK pound sterling/Euro',
      'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-04,,US dollar/Euro',
    ]);
    await loadEcbRates(ch.ingest, body);
    const rates = await ch.reader
      .query({
        query:
          'SELECT rate_date, currency, toString(units_per_eur) AS units_per_eur FROM fx_rates FINAL ORDER BY currency',
        format: 'JSONEachRow',
      })
      .then((r) => r.json());
    expect(rates).toEqual([
      { rate_date: '2026-11-03', currency: 'GBP', units_per_eur: '0.8571' },
      { rate_date: '2026-11-03', currency: 'USD', units_per_eur: '1.0842' },
    ]);
  });
});

describe('loading an older AWS Cost and Usage Report', () => {
  const CUR_CONN = 'c0000000-0000-4000-8000-0000000000a3';
  const header =
    'identity/LineItemId,bill/PayerAccountId,lineItem/UsageAccountId,lineItem/LineItemType,lineItem/UsageStartDate,lineItem/UsageEndDate,lineItem/ProductCode,lineItem/UsageAmount,lineItem/CurrencyCode,lineItem/UnblendedCost,product/ProductName,product/regionCode,pricing/publicOnDemandCost,reservation/EffectiveCost,reservation/ReservationARN,reservation/UnusedAmortizedUpfrontFeeForBillingPeriod,reservation/UnusedRecurringFee,savingsPlan/SavingsPlanARN,savingsPlan/SavingsPlanEffectiveCost,savingsPlan/TotalCommitmentToDate,savingsPlan/UsedCommitment';
  const line = (type: string, cost: string, rest = ',,,,,,,,') =>
    `x,111111111111,222222222222,${type},2026-11-03T00:00:00Z,2026-11-03T01:00:00Z,AmazonEC2,1,USD,${cost},Amazon Elastic Compute Cloud,eu-west-1${rest}`;

  it('bills what AWS invoices and spreads commitments over the usage they cover', async () => {
    const rows = [
      line('Usage', '10', ',12,,,,,,,,'),
      line('DiscountedUsage', '0', ',5,3,arn:ri,,,,,,'),
      line('RIFee', '40', ',,,arn:ri,1,2,,,,'),
      line('Fee', '100', ',,,arn:ri,,,,,,'),
      line('SavingsPlanCoveredUsage', '8', ',8,,,,,arn:sp,6,,'),
      line('SavingsPlanNegation', '-8', ',,,,,,arn:sp,,,'),
      line('SavingsPlanRecurringFee', '7', ',,,,,,arn:sp,,7,6.5'),
      // AWS leaves the product name out on discount lines.
      line('DistributorDiscount', '-1.0000000001', ',,,,,,,,,').replace(
        'Amazon Elastic Compute Cloud',
        '',
      ),
      line('Tax', '2', ',,,,,,,,,'),
    ];
    const result = await load(slice(A, CUR_CONN), csv([header, ...rows]), 'aws-cur-csv');
    expect(result.rows).toBe(9);
    const total = await totals(A, CUR_CONN);
    expect(total.billed).toBeCloseTo(10 + 40 + 100 + 8 - 8 + 7 - 1.0000000001 + 2, 9);
    // usage + reserved usage + unused reservation + covered usage + unused commitment - discount + tax
    expect(total.effective).toBeCloseTo(10 + 3 + 3 + 6 + 0.5 - 1.0000000001 + 2, 9);

    const categories = await ch.admin
      .query({
        query: `SELECT charge_category AS c, toString(sum(list_cost)) AS list, any(service_category) AS s, any(region_id) AS r, groupUniqArray(service_name) AS n
                FROM focus_line_items WHERE connection_id = {c:UUID} GROUP BY c ORDER BY c`,
        query_params: { c: CUR_CONN },
        format: 'JSONEachRow',
      })
      .then((r) => r.json<Record<string, unknown>>());
    const n = ['Amazon Elastic Compute Cloud'];
    expect(categories).toEqual([
      { c: 'Credit', list: '0', s: 'Compute', r: 'eu-west-1', n },
      { c: 'Purchase', list: '0', s: 'Compute', r: 'eu-west-1', n },
      { c: 'Tax', list: '2', s: 'Compute', r: 'eu-west-1', n },
      { c: 'Usage', list: '25', s: 'Compute', r: 'eu-west-1', n },
    ]);
  });
});

describe('costs per resource', () => {
  const CONN = 'c0000000-0000-4000-8000-0000000000c1';
  const HEADER =
    'bill/PayerAccountId,lineItem/UsageAccountId,lineItem/LineItemType,lineItem/UsageStartDate,lineItem/UsageEndDate,lineItem/ProductCode,lineItem/ResourceId,lineItem/CurrencyCode,lineItem/UnblendedCost,lineItem/LineItemDescription,product/productFamily,pricing/term,reservation/EffectiveCost,reservation/ReservationARN,reservation/UnusedAmortizedUpfrontFeeForBillingPeriod,reservation/UnusedRecurringFee';
  const line = (
    type: string,
    day: string,
    resource: string,
    cost: number,
    over: {
      d?: string;
      family?: string;
      term?: string;
      effective?: number;
      ri?: string;
      unused?: number;
    } = {},
  ) =>
    // prettier-ignore
    `1,1,${type},2026-11-${day}T00:00:00Z,2026-11-${day}T01:00:00Z,AmazonEC2,${resource},USD,${String(cost)},${over.d ?? 'x'},${over.family ?? ''},${over.term ?? ''},${String(over.effective ?? '')},${over.ri ?? ''},0,${String(over.unused ?? '')}`;

  it('splits server hours into on demand and reserved, and finds unused reservations', async () => {
    const compute = { family: 'Compute Instance' };
    await load(
      slice(A, CONN),
      csv([
        HEADER,
        line('Usage', '10', 'i-1', 4, { ...compute, term: 'OnDemand' }),
        line('Usage', '11', 'i-1', 1, { d: 'data transfer' }),
        line('DiscountedUsage', '11', 'i-2', 0, { ...compute, term: 'Reserved', effective: 3, ri: 'arn:ri-1' }), // prettier-ignore
        line('RIFee', '01', '', 20, { d: 'USD 0.02 hourly fee', ri: 'arn:ri-1', unused: 7 }),
        line('Tax', '10', 'i-1', 9),
        line('Usage', '30', 'i-1', 100), // the newest day is not complete yet
      ]),
      'aws-cur-csv',
    );
    // A half-finished newer load must not be used, or added to the complete one.
    await loadBillingFile(ch.ingest, {
      ...slice(A, CONN),
      loadId: randomUUID(),
      provider: 'aws',
      format: 'aws-cur-csv',
      body: csv([HEADER, line('Usage', '10', 'i-1', 4)]),
    });

    const costs = await connectionResourceCosts(ch.ingest, { tenantId: A, connectionId: CONN });
    expect(costs?.currency).toBe('USD');
    expect(costs?.resources).toEqual([
      { id: 'i-1', total: 5, computeOnDemand: 4, computeCommitted: 0 },
      { id: 'i-2', total: 3, computeOnDemand: 0, computeCommitted: 3 },
    ]);
    expect(costs?.unusedCommitments).toMatchObject([
      { id: 'arn:ri-1', cost: 7, period: '2026-11-01', description: 'USD 0.02 hourly fee' },
    ]);
  });

  it('knows nothing without a bill, or for another tenant', async () => {
    expect(
      await connectionResourceCosts(ch.ingest, { tenantId: B, connectionId: CONN }),
    ).toBeNull();
  });
});
