import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAnalyticsMigrations } from '../src/migrate.js';
import { TenantCache } from '../src/tenant-cache.js';
import { runTenantQuery } from '../src/tenant-query.js';
import { startClickHouse, type TestClickHouse } from './clickhouse.js';

const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';
const CONNECTION = 'c0000000-0000-4000-8000-00000000000c';

let clickhouse: TestClickHouse;
let redisContainer: StartedTestContainer;
let redis: Redis;

beforeAll(async () => {
  [clickhouse, redisContainer] = await Promise.all([
    startClickHouse(),
    new GenericContainer('redis:8.12.2-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start(),
  ]);
  redis = new Redis(redisContainer.getMappedPort(6379), redisContainer.getHost());
  expect(await runAnalyticsMigrations(clickhouse.admin)).toEqual([]); // idempotent

  const row = (tenant: string, service: string, cost: number) => ({
    tenant_id: tenant,
    charge_date: '2026-11-15',
    connection_id: CONNECTION,
    billing_period_start: '2026-11-01',
    provider_name: 'aws',
    billing_account_id: tenant === A ? '111111111111' : '222222222222',
    sub_account_id: '',
    service_name: service,
    service_category: 'Compute',
    region_id: 'eu-west-1',
    charge_category: 'Usage',
    billing_currency: 'USD',
    billed_cost: cost,
    effective_cost: cost,
    list_cost: cost,
  });
  await clickhouse.ingest.insert({
    table: 'cost_daily',
    format: 'JSONEachRow',
    values: [row(A, 'Amazon EC2', 100.5), row(A, 'Amazon S3', 20), row(B, 'Amazon EC2', 9999)],
  });
});

afterAll(async () => {
  redis.disconnect();
  await Promise.all([clickhouse.close(), redisContainer.stop()]);
});

describe('ClickHouse tenant isolation', () => {
  const query = (tenantId: string) =>
    runTenantQuery(clickhouse.reader, {
      tenantId,
      table: 'cost_daily',
      groupBy: ['billing_account_id', 'service_name'],
      measures: ['billed_cost'],
      from: '2026-11-01',
      to: '2026-11-30',
    });

  it('returns only the requesting tenant rows', async () => {
    const rows = await query(A);
    expect(rows.map((r) => r.billing_account_id)).toEqual(['111111111111', '111111111111']);
    expect(rows.map((r) => Number(r.billed_cost)).reduce((a, b) => a + b)).toBeCloseTo(120.5);
    expect((await query(B)).map((r) => r.billed_cost)).toEqual(['9999']);
  });

  it('cannot widen the scope through filter values', async () => {
    const rows = await runTenantQuery(clickhouse.reader, {
      tenantId: A,
      table: 'cost_daily',
      groupBy: ['billing_account_id'],
      measures: ['billed_cost'],
      from: '2026-11-01',
      to: '2026-11-30',
      filters: { billing_account_id: ['222222222222', "' OR 1=1 OR '"] },
    });
    expect(rows).toEqual([]);
  });

  // Defence in depth: even SQL that forgets the tenant filter only sees the tenant in the setting.
  it('row policies hide other tenants from hand-written reader SQL', async () => {
    const result = await clickhouse.reader.query({
      query: 'SELECT DISTINCT tenant_id FROM cost_daily',
      format: 'JSONEachRow',
      clickhouse_settings: { SQL_tenant_id: A },
    });
    expect(await result.json()).toEqual([{ tenant_id: A }]);
  });

  it('a reader query without a tenant fails instead of returning every tenant', async () => {
    await expect(
      clickhouse.reader.query({ query: 'SELECT count() FROM cost_daily', format: 'JSONEachRow' }),
    ).rejects.toThrow(/SQL_tenant_id/);
  });

  it('the reader cannot write or delete', async () => {
    await expect(
      clickhouse.reader.command({
        query: `DELETE FROM cost_daily WHERE tenant_id = '${B}'`,
        clickhouse_settings: { SQL_tenant_id: A },
      }),
    ).rejects.toThrow();
    await expect(
      clickhouse.reader.insert({
        table: 'cost_daily',
        format: 'JSONEachRow',
        values: [{ tenant_id: A }],
        clickhouse_settings: { SQL_tenant_id: A },
      }),
    ).rejects.toThrow();
  });
});

describe('Redis tenant isolation', () => {
  it('keeps the same query apart per tenant', async () => {
    const cache = new TenantCache(redis);
    const q = { view: 'top-services', month: '2026-11' };
    await cache.set(A, 'costs', q, { total: 120.5 });
    expect(await cache.get(A, 'costs', q)).toEqual({ total: 120.5 });
    expect(await cache.get(B, 'costs', q)).toBeNull();
    const keys = await redis.keys('t:*:cache:*');
    expect(keys.every((k) => k.startsWith(`t:${A}:`))).toBe(true);
  });

  it('invalidates one tenant without touching another', async () => {
    const cache = new TenantCache(redis);
    const q = { view: 'summary' };
    await cache.set(A, 'costs', q, 'a');
    await cache.set(B, 'costs', q, 'b');
    await cache.invalidateTenant(A);
    expect(await cache.get(A, 'costs', q)).toBeNull();
    expect(await cache.get(B, 'costs', q)).toBe('b');
  });

  it('does not keep a result that was overtaken by new data', async () => {
    const cache = new TenantCache(redis);
    const q = { view: 'race' };
    const old = await cache.wrap(A, 'costs', q, async () => {
      await cache.invalidateTenant(A); // a sync finishes while the old figures are computed
      return 'old';
    });
    expect(old).toBe('old');
    expect(await cache.wrap(A, 'costs', q, () => Promise.resolve('new'))).toBe('new');
    expect(await cache.wrap(A, 'costs', q, () => Promise.resolve('newer'))).toBe('new');
  });

  it('rejects tenant ids that could escape the namespace', async () => {
    const cache = new TenantCache(redis);
    await expect(cache.get(`${A}:*`, 'costs', {})).rejects.toThrow();
    await expect(cache.invalidateTenant('*')).rejects.toThrow();
  });
});
