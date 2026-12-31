import { type ClickHouseClient } from '@clickhouse/client';
import { z } from 'zod';

/** What one connection paid per resource over the last 30 days of its bill. */
export interface ConnectionResourceCosts {
  currency: string;
  resources: { id: string; total: number; computeOnDemand: number; computeCommitted: number }[];
  /** Reservations and savings plans paid for but not used, in one billing month. */
  unusedCommitments: {
    id: string;
    description: string;
    service: string;
    region: string | null;
    cost: number;
    period: string;
  }[];
}

const MAX_RESOURCES = 200_000;

/**
 * Per-resource costs for the recommendation engine (worker only, as the ingest user; the API never
 * calls this). The tenant and connection filters are fixed parts of every query. Null when no bill
 * has been loaded. While a month is being replaced two loads exist side by side: the larger one is
 * the complete one.
 */
export async function connectionResourceCosts(
  ch: ClickHouseClient,
  slice: { tenantId: string; connectionId: string },
): Promise<ConnectionResourceCosts | null> {
  const query_params = {
    tenant_id: z.uuid().parse(slice.tenantId),
    connection_id: z.uuid().parse(slice.connectionId),
  };
  const owned = 'tenant_id = {tenant_id:UUID} AND connection_id = {connection_id:UUID}';
  const rows = async <T>(query: string, extra: Record<string, unknown> = {}): Promise<T[]> => {
    const result = await ch.query({
      query,
      query_params: { ...query_params, ...extra },
      format: 'JSONEachRow',
    });
    return result.json<T>();
  };

  const loads = await rows<{ load: string; last_day: string; period: string }>(`
    SELECT
      toString(billing_period_start) AS period,
      toString(argMax(load_id, lines)) AS load,
      toString(argMax(last_day, lines)) AS last_day
    FROM (
      SELECT billing_period_start, load_id, count() AS lines,
        maxIf(charge_date, charge_category = 'Usage') AS last_day
      FROM focus_line_items WHERE ${owned}
      GROUP BY billing_period_start, load_id
    )
    GROUP BY billing_period_start ORDER BY billing_period_start DESC LIMIT 3`);
  const newest = loads[0];
  if (!newest) return null;
  const load_ids = loads.map((l) => l.load);
  const current = `${owned} AND load_id IN {load_ids:Array(UUID)}`;
  const lastDay = loads.map((l) => l.last_day).reduce((a, b) => (b > a ? b : a));

  const [currency] = await rows<{ c: string }>(
    `SELECT billing_currency AS c FROM focus_line_items WHERE ${current}
     GROUP BY c ORDER BY count() DESC LIMIT 1`,
    { load_ids },
  );
  if (!currency) return null;

  // The newest day of a bill is still incomplete, so the 30 days end the day before.
  const resources = await rows<{ id: string; total: number; od: number; co: number }>(
    `WITH resource_type = 'Compute Instance'
        OR match(charge_description, '(?i)instance.?hour|reserved instance applied') AS compute,
      pricing_category = 'Committed' OR commitment_discount_id != '' AS committed
    SELECT resource_id AS id,
      toFloat64(sum(effective_cost)) AS total,
      toFloat64(sumIf(effective_cost, compute AND NOT committed)) AS od,
      toFloat64(sumIf(effective_cost, compute AND committed)) AS co
    FROM focus_line_items
    WHERE ${current} AND charge_category = 'Usage' AND resource_id != ''
      AND billing_currency = {currency:String}
      AND charge_date >= {last_day:Date} - 30 AND charge_date < {last_day:Date}
    GROUP BY resource_id HAVING total > 0
    ORDER BY total DESC LIMIT ${String(MAX_RESOURCES)}`,
    { load_ids, currency: currency.c, last_day: lastDay },
  );

  // Fees for a month are dated on its first day, so they are read per month: the newest one, or
  // the one before while the newest has only just begun.
  const month = Number(newest.last_day.slice(8, 10)) < 15 ? (loads[1] ?? newest) : newest;
  const unused = await rows<{ id: string; d: string; s: string; r: string; cost: number }>(
    `SELECT commitment_discount_id AS id, any(charge_description) AS d, any(service_name) AS s,
      any(region_id) AS r, toFloat64(sum(effective_cost)) AS cost
    FROM focus_line_items
    WHERE ${owned} AND load_id = {load:UUID} AND billing_currency = {currency:String}
      AND commitment_discount_id != ''
      AND (resource_id = '' OR resource_id = commitment_discount_id)
      AND charge_category IN ('Usage', 'Purchase')
    GROUP BY id HAVING cost > 0 ORDER BY cost DESC LIMIT 1000`,
    { load: month.load, currency: currency.c },
  );

  return {
    currency: currency.c,
    resources: resources.map((r) => ({
      id: r.id,
      total: r.total,
      computeOnDemand: r.od,
      computeCommitted: r.co,
    })),
    unusedCommitments: unused.map((u) => ({
      id: u.id,
      description: u.d,
      service: u.s,
      region: u.r || null,
      cost: u.cost,
      period: month.period,
    })),
  };
}
