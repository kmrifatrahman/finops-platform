import { type ClickHouseClient, createClient } from '@clickhouse/client';
import { Redis } from 'ioredis';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAnalyticsMigrations } from '../src/migrate.js';
import { TenantCache } from '../src/tenant-cache.js';
import { runTenantQuery } from '../src/tenant-query.js';

const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';

let clickhouse: StartedTestContainer;
let redisContainer: StartedTestContainer;
let ch: ClickHouseClient;
let redis: Redis;

beforeAll(async () => {
  [clickhouse, redisContainer] = await Promise.all([
    new GenericContainer('clickhouse/clickhouse-server:26.8.64.6-alpine')
      .withEnvironment({
        CLICKHOUSE_DB: 'finops',
        CLICKHOUSE_USER: 'finops',
        CLICKHOUSE_PASSWORD: 'test-password',
      })
      .withExposedPorts(8123)
      .withWaitStrategy(Wait.forHttp('/ping', 8123).forStatusCode(200))
      .start(),
    new GenericContainer('redis:8.12.2-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start(),
  ]);
  ch = createClient({
    url: `http://${clickhouse.getHost()}:${clickhouse.getMappedPort(8123)}`,
    database: 'finops',
    username: 'finops',
    password: 'test-password',
  });
  redis = new Redis(redisContainer.getMappedPort(6379), redisContainer.getHost());

  expect(await runAnalyticsMigrations(ch)).toEqual(['0001_cost_daily.sql']);
  expect(await runAnalyticsMigrations(ch)).toEqual([]); // idempotent

  const row = (tenant: string, service: string, cost: number) => ({
    tenant_id: tenant,
    charge_date: '2026-11-15',
    provider_name: 'aws',
    billing_account_id: tenant === A ? '111111111111' : '222222222222',
    sub_account_id: '',
    service_name: service,
    region_id: 'eu-west-1',
    billing_currency: 'USD',
    billed_cost: cost,
    effective_cost: cost,
  });
  await ch.insert({
    table: 'cost_daily',
    format: 'JSONEachRow',
    values: [row(A, 'Amazon EC2', 100.5), row(A, 'Amazon S3', 20), row(B, 'Amazon EC2', 9999)],
  });
});

afterAll(async () => {
  await ch.close();
  redis.disconnect();
  await Promise.all([clickhouse.stop(), redisContainer.stop()]);
});

describe('ClickHouse tenant isolation', () => {
  const query = (tenantId: string) =>
    runTenantQuery(ch, {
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
    const rows = await runTenantQuery(ch, {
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

  it('rejects tenant ids that could escape the namespace', async () => {
    const cache = new TenantCache(redis);
    await expect(cache.get(`${A}:*`, 'costs', {})).rejects.toThrow();
    await expect(cache.invalidateTenant('*')).rejects.toThrow();
  });
});
