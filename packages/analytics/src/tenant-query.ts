import { type ClickHouseClient } from '@clickhouse/client';
import { z } from 'zod';

/**
 * Every ClickHouse read goes through here. Callers choose only allow-listed identifiers; every value
 * is a bound parameter; and the tenant filter is always the first predicate, so no code path can
 * build a query that spans tenants. The API also connects as the reader user, whose row policies
 * only return rows of the tenant in the SQL_tenant_id setting (ADR-020), so isolation holds in the
 * database too.
 */
export const TABLES = {
  cost_daily: {
    dateColumn: 'charge_date',
    dimensions: [
      'charge_date',
      'billing_period_start',
      'connection_id',
      'provider_name',
      'billing_account_id',
      'sub_account_id',
      'service_name',
      'service_category',
      'region_id',
      'charge_category',
      'billing_currency',
    ],
    measures: {
      billed_cost: 'sum(billed_cost)',
      effective_cost: 'sum(effective_cost)',
      list_cost: 'sum(list_cost)',
    },
  },
} as const satisfies Record<
  string,
  { dateColumn: string; dimensions: readonly string[]; measures: Record<string, string> }
>;

export type TableName = keyof typeof TABLES;
export type Dimension<T extends TableName> = (typeof TABLES)[T]['dimensions'][number];
export type Measure<T extends TableName> = keyof (typeof TABLES)[T]['measures'] & string;

export interface TenantQuery<T extends TableName> {
  tenantId: string;
  table: T;
  groupBy: Dimension<T>[];
  measures: Measure<T>[];
  /** Inclusive ISO dates (YYYY-MM-DD). */
  from: string;
  to: string;
  filters?: Partial<Record<Dimension<T>, string[]>>;
  /** Defaults to 1000; never unbounded. */
  limit?: number;
}

export const MAX_ROWS = 10_000;

const isoDate = z.iso.date();

export interface BuiltQuery {
  query: string;
  query_params: Record<string, unknown>;
  /** Read by the reader user's row policies. */
  clickhouse_settings: { SQL_tenant_id: string };
}

/** Settings that scope a reader-user query to one tenant. */
export function tenantSettings(tenantId: string): { SQL_tenant_id: string } {
  return { SQL_tenant_id: z.uuid().parse(tenantId) };
}

export function buildTenantQuery<T extends TableName>(q: TenantQuery<T>): BuiltQuery {
  const spec = TABLES[q.table] as (typeof TABLES)[TableName] | undefined;
  if (!spec) throw new Error(`Unknown table`);
  const tenantId = z.uuid().parse(q.tenantId);
  const from = isoDate.parse(q.from);
  const to = isoDate.parse(q.to);
  const dims = spec.dimensions as readonly string[];
  const measures = spec.measures as Record<string, string>;

  for (const d of q.groupBy) if (!dims.includes(d)) throw new Error(`Unknown dimension: ${d}`);
  if (q.measures.length === 0) throw new Error('At least one measure is required');
  for (const m of q.measures) if (!(m in measures)) throw new Error(`Unknown measure: ${m}`);
  const limit = Math.min(Math.max(1, Math.trunc(q.limit ?? 1000)), MAX_ROWS);

  const params: Record<string, unknown> = { tenant_id: tenantId, from, to, limit };
  const where = [
    'tenant_id = {tenant_id:UUID}',
    `${spec.dateColumn} BETWEEN {from:Date} AND {to:Date}`,
  ];
  Object.entries(q.filters ?? {}).forEach(([dim, values], i) => {
    if (!dims.includes(dim)) throw new Error(`Unknown dimension: ${dim}`);
    const list = z.array(z.string().max(512)).max(500).parse(values);
    if (list.length === 0) return;
    params[`f${i}`] = list;
    where.push(`${dim} IN {f${i}:Array(String)}`);
  });

  const select = [...q.groupBy, ...q.measures.map((m) => `toString(${measures[m] ?? ''}) AS ${m}`)];
  const orderBy = q.groupBy.length > 0 ? `ORDER BY ${q.groupBy.join(', ')}` : '';
  const groupBy = q.groupBy.length > 0 ? `GROUP BY ${q.groupBy.join(', ')}` : '';
  return {
    query: [
      `SELECT ${select.join(', ')}`,
      `FROM ${q.table}`,
      `WHERE ${where.join(' AND ')}`,
      groupBy,
      orderBy,
      'LIMIT {limit:UInt32}',
    ]
      .filter(Boolean)
      .join('\n'),
    query_params: params,
    clickhouse_settings: tenantSettings(tenantId),
  };
}

/** Measures come back as decimal strings so money keeps its precision. */
export async function runTenantQuery<T extends TableName>(
  ch: ClickHouseClient,
  q: TenantQuery<T>,
): Promise<Record<string, string>[]> {
  const built = buildTenantQuery(q);
  const result = await ch.query({ ...built, format: 'JSONEachRow' });
  return result.json<Record<string, string>>();
}
