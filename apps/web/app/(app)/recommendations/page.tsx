import { can } from '@finops/auth';
import {
  PILLAR_LABELS,
  PILLARS,
  type Recommendation,
  recommendationListSchema,
  type RecommendationStatus,
} from '@finops/contracts';
import { CircleCheck, ScanSearch } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { SeverityBadge, StatusBadge } from '@/components/recommendation-badges';
import { ScanPanel } from '@/components/scan-panel';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { formatMoney } from '@/lib/money';
import { apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Recommendations' };

const VIEWS: { id: string; label: string; statuses: RecommendationStatus[] }[] = [
  { id: 'todo', label: 'To do', statuses: ['open', 'accepted'] },
  { id: 'later', label: 'Snoozed and dismissed', statuses: ['snoozed', 'dismissed'] },
  { id: 'done', label: 'Done', statuses: ['implemented', 'resolved'] },
];

export default async function RecommendationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) return null;
  const query = await searchParams;
  const view = VIEWS.find((v) => v.id === query.view) ?? VIEWS[0];
  const pillar = PILLARS.find((p) => p === query.pillar) ?? null;
  const data = await apiCall(current.session, '/recommendations', recommendationListSchema, {
    tenantId: activeTenant.tenantId,
  });

  if (data.scannableConnections === 0) {
    return (
      <Page>
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <ScanSearch className="text-muted-foreground size-10" aria-hidden />
            <h2 className="text-lg font-semibold">Connect an AWS account first</h2>
            <p className="text-muted-foreground max-w-md text-sm">
              CloudOpt then scans it, with read-only access, for savings and for security and
              architecture problems. Azure and Google Cloud follow later.
            </p>
            <Button asChild>
              <Link href="/connections">Go to cloud connections</Link>
            </Button>
          </CardContent>
        </Card>
      </Page>
    );
  }

  const inView = data.recommendations.filter((r) => view?.statuses.includes(r.status));
  const shown = inView.filter((r) => !pillar || r.pillar === pillar);
  const link = (next: { view?: string; pillar?: string | null }) => {
    const params = new URLSearchParams();
    const v = next.view ?? view?.id;
    const p = next.pillar === undefined ? pillar : next.pillar;
    if (v && v !== 'todo') params.set('view', v);
    if (p) params.set('pillar', p);
    const text = params.toString();
    return `/recommendations${text ? `?${text}` : ''}`;
  };
  const scanned = data.scans.some((s) => s.status === 'succeeded');

  return (
    <Page>
      <Card>
        <CardContent>
          <ScanPanel scans={data.scans} canScan={can(activeTenant.role, 'connections:manage')} />
        </CardContent>
      </Card>

      {data.savings.length > 0 && (
        <Card>
          <CardContent>
            <p className="text-muted-foreground text-sm">Possible saving</p>
            <p className="text-2xl font-semibold" data-testid="possible-saving">
              {data.savings.map((s) => formatMoney(s.monthly, s.currency)).join(' + ')} a month
            </p>
            <p className="text-muted-foreground text-xs">
              Everything still to do, based on what you paid in the last 30 days. Each resource
              counts once. Some savings are upper limits; see the details.
            </p>
          </CardContent>
        </Card>
      )}

      <nav aria-label="Pillars" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {PILLARS.map((p) => {
          const items = inView.filter((r) => r.pillar === p);
          const urgent = items.filter((r) => r.severity === 'critical' || r.severity === 'high');
          const selected = pillar === p;
          return (
            <Link
              key={p}
              href={link({ pillar: selected ? null : p })}
              aria-current={selected ? 'true' : undefined}
              data-testid={`pillar-${p}`}
              className={cn(
                'hover:bg-accent bg-card rounded-xl border p-4 shadow-sm',
                selected && 'border-foreground bg-accent',
              )}
            >
              <span className="text-sm">{PILLAR_LABELS[p]}</span>
              <span className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-semibold">{items.length}</span>
                <span className="text-muted-foreground text-xs">
                  {urgent.length > 0
                    ? `${String(urgent.length)} critical or high`
                    : items.length > 0
                      ? 'none urgent'
                      : 'nothing here'}
                </span>
              </span>
            </Link>
          );
        })}
      </nav>

      <nav aria-label="Status" className="flex flex-wrap gap-2 text-sm">
        {VIEWS.map((v) => (
          <Link
            key={v.id}
            href={link({ view: v.id })}
            aria-current={v === view ? 'page' : undefined}
            className={cn('rounded-md px-3 py-1.5', v === view ? 'bg-accent font-medium' : 'hover:bg-accent')} // prettier-ignore
          >
            {v.label}
          </Link>
        ))}
        {pillar && (
          <Link href={link({ pillar: null })} className="ml-auto px-3 py-1.5 underline">
            Show all pillars
          </Link>
        )}
      </nav>

      {shown.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-8 text-center text-sm">
            <CircleCheck className="text-muted-foreground size-8" aria-hidden />
            <p>{scanned ? 'Nothing here.' : 'Results appear here after the first scan.'}</p>
          </CardContent>
        </Card>
      ) : (
        <RecommendationTable rows={shown} />
      )}
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Recommendations</h1>
        <p className="text-muted-foreground text-sm">
          Checks of your AWS accounts, grouped by the six pillars of the AWS Well-Architected
          Framework. CloudOpt only reads your account; you decide and make the changes.
        </p>
      </div>
      {children}
    </div>
  );
}

const regionText = (regions: string[]) =>
  regions.length === 0
    ? 'All regions'
    : regions.length <= 2
      ? regions.join(', ')
      : `${String(regions.length)} regions`;

/** Names the first few resources, with the ID when that is all we have or adds something. */
function AffectedResources({ of: r }: { of: Recommendation }) {
  const more = r.resourceCount - r.topResources.length;
  return (
    <ul className="flex flex-col gap-1">
      {r.topResources.map((x) => {
        // The account itself: its name and number are in the next column.
        if (x.id === r.account.id) return <li key={x.id}>The whole account</li>;
        return (
          <li key={x.id} className="break-all">
            {x.name ?? x.id}
            {!x.name && x.context && (
              <span className="text-muted-foreground block text-xs">{x.context}</span>
            )}
            {x.name && x.name !== x.id && r.resourceCount === 1 && (
              <span className="text-muted-foreground block text-xs">{x.id}</span>
            )}
          </li>
        );
      })}
      {more > 0 && <li className="text-muted-foreground text-xs">and {more} more</li>}
    </ul>
  );
}

function RecommendationTable({ rows }: { rows: Recommendation[] }) {
  return (
    <Card className="overflow-x-auto py-0">
      <table className="w-full text-sm" data-testid="recommendations">
        <thead className="text-muted-foreground border-b text-left">
          <tr>
            <th className="px-4 py-3 font-medium">Priority</th>
            <th className="px-4 py-3 font-medium">Recommendation</th>
            <th className="px-4 py-3 font-medium">Resources</th>
            <th className="px-4 py-3 font-medium">Account</th>
            <th className="px-4 py-3 font-medium">Effort</th>
            <th className="px-4 py-3 text-right font-medium">Saving a month</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="px-4 py-3">
                <SeverityBadge severity={r.severity} />
              </td>
              <td className="px-4 py-3">
                <Link
                  href={`/recommendations/${r.id}`}
                  className="font-medium break-words hover:underline"
                >
                  {r.title}
                </Link>
                <span className="text-muted-foreground mt-1 flex items-center gap-2 text-xs">
                  {PILLAR_LABELS[r.pillar]}
                  {r.status !== 'open' && <StatusBadge status={r.status} />}
                </span>
              </td>
              <td className="max-w-xs px-4 py-3">
                <AffectedResources of={r} />
              </td>
              <td className="px-4 py-3">
                {r.account.name}
                <span className="text-muted-foreground block text-xs">{r.account.id}</span>
                <span className="text-muted-foreground block text-xs">{regionText(r.regions)}</span>
              </td>
              <td className="px-4 py-3 capitalize">{r.effort}</td>
              <td className="px-4 py-3 text-right tabular-nums">
                {r.monthlySaving && r.currency && Number(r.monthlySaving) > 0
                  ? formatMoney(r.monthlySaving, r.currency)
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
