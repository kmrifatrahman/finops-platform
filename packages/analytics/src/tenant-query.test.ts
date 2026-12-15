import { describe, expect, it } from 'vitest';
import { buildTenantQuery, MAX_ROWS } from './tenant-query.js';

const TENANT = 'a0000000-0000-4000-8000-000000000001';
const base = {
  tenantId: TENANT,
  table: 'cost_daily' as const,
  groupBy: ['service_name' as const],
  measures: ['billed_cost' as const],
  from: '2026-11-01',
  to: '2026-11-30',
};

describe('buildTenantQuery', () => {
  it('always filters by tenant first, with bound parameters', () => {
    const { query, query_params } = buildTenantQuery(base);
    expect(query).toMatch(/WHERE tenant_id = \{tenant_id:UUID\} AND/);
    expect(query_params.tenant_id).toBe(TENANT);
    expect(query).not.toContain(TENANT);
  });

  it('scopes the query to the tenant for the reader row policies', () => {
    expect(buildTenantQuery(base).clickhouse_settings).toEqual({ SQL_tenant_id: TENANT });
  });

  it('binds filter values instead of inlining them', () => {
    const evil = "x') OR 1=1 --";
    const { query, query_params } = buildTenantQuery({
      ...base,
      filters: { provider_name: ['aws', evil] },
    });
    expect(query).toContain('provider_name IN {f0:Array(String)}');
    expect(query).not.toContain(evil);
    expect(query_params.f0).toEqual(['aws', evil]);
  });

  it('rejects identifiers outside the allow-list', () => {
    const unsafe = base as unknown as Parameters<typeof buildTenantQuery>[0] & {
      groupBy: string[];
      measures: string[];
    };
    expect(() => buildTenantQuery({ ...unsafe, groupBy: ['tenant_id'] } as never)).toThrow(
      /Unknown dimension/,
    );
    expect(() =>
      buildTenantQuery({ ...unsafe, groupBy: ['service_name; DROP TABLE x'] } as never),
    ).toThrow(/Unknown dimension/);
    expect(() => buildTenantQuery({ ...unsafe, measures: ['sleep(10)'] } as never)).toThrow(
      /Unknown measure/,
    );
    expect(() => buildTenantQuery({ ...base, table: 'system.users' } as never)).toThrow();
    expect(() => buildTenantQuery({ ...base, filters: { 'x=1 OR 1': ['a'] } } as never)).toThrow(
      /Unknown dimension/,
    );
  });

  it('validates the tenant id and dates', () => {
    expect(() => buildTenantQuery({ ...base, tenantId: "' OR 1=1" })).toThrow();
    expect(() => buildTenantQuery({ ...base, from: '2026-11-01; DROP' })).toThrow();
  });

  it('caps the row limit', () => {
    expect(buildTenantQuery({ ...base, limit: 10 ** 9 }).query_params.limit).toBe(MAX_ROWS);
    expect(buildTenantQuery({ ...base, limit: 0 }).query_params.limit).toBe(1);
  });
});
