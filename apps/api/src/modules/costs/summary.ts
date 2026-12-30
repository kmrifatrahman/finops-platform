import { type CostBreakdown, type CostBreakdownRow, type CostSummary } from '@finops/contracts';

type Row = Record<string, string>;
export interface SummaryRows extends Record<CostBreakdown, Row[]> {
  months: Row[];
  daily: Row[];
}

const DIMENSION: Record<CostBreakdown, string> = {
  service: 'service_name',
  region: 'region_id',
  account: 'sub_account_id',
};

/** The current and the three previous billing months (UTC), oldest first. */
export function summaryPeriods(now: Date): string[] {
  return [3, 2, 1, 0].map((back) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
      .toISOString()
      .slice(0, 10),
  );
}

const previousMonth = (period: string) => {
  const [year = 0, month = 1] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
};

const size = (amount: string) => Math.abs(Number(amount));

/**
 * Cost per day. A bill can hold charges dated outside its month (AWS dates a domain renewal on the
 * expiry day, weeks later); they count on the first day of the month that bills them, so the days
 * always add up to the month.
 */
function dailyCosts(rows: Row[]): { date: string; effective: string }[] {
  const byDate = new Map<string, number>();
  for (const r of rows) {
    const period = r.billing_period_start ?? '';
    const charged = r.charge_date ?? '';
    const date = charged.slice(0, 7) === period.slice(0, 7) ? charged : period;
    byDate.set(date, (byDate.get(date) ?? 0) + Number(r.effective_cost ?? '0'));
  }
  return [...byDate]
    .map(([date, effective]) => ({ date, effective: effective.toFixed(10) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Shapes the query results per currency. The newest month with data counts as the current one, so
 * the first hours of a new month still show the last bill instead of nothing.
 */
export function buildSummary(rows: SummaryRows): CostSummary {
  const currencies = [...new Set(rows.months.map((r) => r.billing_currency ?? ''))].sort();
  return {
    currencies: currencies.map((currency) => {
      const own = (list: Row[]) => list.filter((r) => r.billing_currency === currency);
      const months = own(rows.months)
        .map((r) => ({
          period: r.billing_period_start ?? '',
          billed: r.billed_cost ?? '0',
          effective: r.effective_cost ?? '0',
        }))
        .sort((a, b) => a.period.localeCompare(b.period));
      const current = months.at(-1)?.period ?? '';
      const previous = previousMonth(current);

      const breakdown = (kind: CostBreakdown): CostBreakdownRow[] => {
        const byName = new Map<string, CostBreakdownRow>();
        for (const r of own(rows[kind])) {
          const period = r.billing_period_start;
          if (period !== current && period !== previous) continue;
          const name = r[DIMENSION[kind]] ?? '';
          const row = byName.get(name) ?? { name, current: '0', previous: '0' };
          row[period === current ? 'current' : 'previous'] = r.billed_cost ?? '0';
          byName.set(name, row);
        }
        return (
          [...byName.values()]
            .filter((r) => Number(r.current) !== 0 || Number(r.previous) !== 0)
            // By size, so a large discount or refund is as visible as a large cost.
            .sort(
              (a, b) => size(b.current) - size(a.current) || size(b.previous) - size(a.previous),
            )
        );
      };

      return {
        currency,
        months,
        daily: dailyCosts(own(rows.daily)),
        breakdowns: {
          service: breakdown('service'),
          region: breakdown('region'),
          account: breakdown('account'),
        },
      };
    }),
  };
}
