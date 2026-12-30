import { type CostBreakdownRow, type CurrencyCosts } from '@finops/contracts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatChange, formatMoney, monthName, sameDays } from '@/lib/money';
import { DailyCostChart } from './daily-cost-chart';

const ROWS_SHOWN = 10;

/** The dashboard's cost section for one billing currency. */
export function CostOverview({ costs }: { costs: CurrencyCosts }) {
  const { currency, months, daily, breakdowns } = costs;
  const current = months.at(-1);
  if (!current) return null;
  const earlier = months.slice(0, -1).slice(-2).reverse();
  const previous = earlier[0];
  const compared = previous ? sameDays(daily, current.period, previous.period) : null;
  const change = compared ? formatChange(compared.current, compared.previous) : null;

  return (
    <section aria-label={`Costs in ${currency}`} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          title={
            compared?.complete ? monthName(current.period) : `${monthName(current.period)} so far`
          }
          value={formatMoney(current.billed, currency)}
          note="Billed by your provider"
          testId="current-month"
        />
        {earlier.map((m) => (
          <Figure
            key={m.period}
            title={monthName(m.period)}
            value={formatMoney(m.billed, currency)}
            note="Billed by your provider"
          />
        ))}
        {compared && change && previous && (
          <Figure
            title="Change"
            value={change}
            note={`${compared.complete ? 'Whole month' : `First ${String(compared.days)} days`}, compared with ${monthName(previous.period)}`}
          />
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Cost per day</CardTitle>
          <CardDescription>
            Reservations and savings plans are spread over the days they cover, so daily costs can
            differ slightly from the bill.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DailyCostChart daily={daily} currency={currency} />
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Breakdown title="Services" rows={breakdowns.service} costs={costs} wide />
        <Breakdown title="Regions" rows={breakdowns.region} costs={costs} />
        <Breakdown title="Accounts" rows={breakdowns.account} costs={costs} />
      </div>
    </section>
  );
}

function Figure(props: { title: string; value: string; note: string; testId?: string }) {
  return (
    <Card className="gap-2">
      <CardHeader>
        <CardDescription>{props.title}</CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-semibold" data-testid={props.testId}>
          {props.value}
        </p>
        <p className="text-muted-foreground text-xs">{props.note}</p>
      </CardContent>
    </Card>
  );
}

/** The largest rows, the rest added up as "Other", so the column always equals the month's total. */
export function withOther(rows: CostBreakdownRow[], shown = ROWS_SHOWN): CostBreakdownRow[] {
  if (rows.length <= shown + 1) return rows;
  const rest = rows.slice(shown);
  const sum = (key: 'current' | 'previous') =>
    rest.reduce((total, r) => total + Number(r[key]), 0).toFixed(10);
  return [
    ...rows.slice(0, shown),
    { name: `Other (${String(rest.length)})`, current: sum('current'), previous: sum('previous') },
  ];
}

function Breakdown({
  title,
  rows,
  costs,
  wide,
}: {
  title: string;
  rows: CostBreakdownRow[];
  costs: CurrencyCosts;
  wide?: boolean;
}) {
  const { currency, months } = costs;
  const current = months.at(-1);
  const previous = months.at(-2);
  const max = Math.max(...rows.map((r) => Number(r.current)), 0.01);
  return (
    <Card className={wide ? 'lg:col-span-2' : undefined}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm" data-testid={`costs-${title.toLowerCase()}`}>
          <thead className="text-muted-foreground border-b text-xs">
            <tr>
              <th className="py-2 pr-4 text-left font-medium">Name</th>
              <th className="py-2 pr-4 text-right font-medium">
                {current && monthName(current.period)}
              </th>
              {previous && (
                <th className="py-2 text-right font-medium">{monthName(previous.period)}</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y">
            {withOther(rows).map((row) => (
              <tr key={row.name}>
                <td className="py-2 pr-4">
                  {row.name ||
                    (title === 'Regions' ? 'No region (such as discounts)' : 'Not assigned')}
                  <svg
                    viewBox="0 0 100 4"
                    preserveAspectRatio="none"
                    className="mt-1 h-1 w-full"
                    aria-hidden
                  >
                    <rect
                      width={Math.max(0, (Number(row.current) / max) * 100)}
                      height={4}
                      className="fill-[#257de0] dark:fill-[#338ced]"
                    />
                  </svg>
                </td>
                <td className="py-2 pr-4 text-right tabular-nums">
                  {formatMoney(row.current, currency)}
                </td>
                {previous && (
                  <td className="text-muted-foreground py-2 text-right tabular-nums">
                    {formatMoney(row.previous, currency)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
