import { can } from '@finops/auth';
import { PILLAR_LABELS, recommendationDetailSchema } from '@finops/contracts';
import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CopyButton } from '@/components/copy-button';
import { RecommendationActions } from '@/components/recommendation-actions';
import { SeverityBadge, StatusBadge } from '@/components/recommendation-badges';
import { formatUtc } from '@/lib/time';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatMoney } from '@/lib/money';
import { ApiError, apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

export const metadata: Metadata = { title: 'Recommendation' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function RecommendationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) return null;
  let r;
  try {
    r = await apiCall(current.session, `/recommendations/${id}`, recommendationDetailSchema, {
      tenantId: activeTenant.tenantId,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const { currency } = r;
  const money = (amount: string | number | null) =>
    amount !== null && currency && Number(amount) > 0 ? formatMoney(amount, currency) : null;
  const saving = money(r.monthlySaving);
  const withSavings = r.resources.some((x) => money(x.saving) !== null);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <div>
        <Link
          href="/recommendations"
          className="text-muted-foreground inline-flex items-center gap-1 text-sm hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden />
          All recommendations
        </Link>
        <p className="text-muted-foreground mt-3 text-sm">{PILLAR_LABELS[r.pillar]}</p>
        <h1 className="text-2xl font-semibold tracking-tight break-words">{r.title}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <SeverityBadge severity={r.severity} />
          <StatusBadge status={r.status} />
          {r.snoozedUntil && <span>until {r.snoozedUntil.slice(0, 10)}</span>}
          {r.statusNote && <span className="text-muted-foreground">{r.statusNote}</span>}
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-4">
          <p>{r.why}</p>
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            <Fact label="Saving a month" value={saving ?? 'None or not known'} />
            <Fact label="Effort" value={capital(r.effort)} />
            <Fact label="Risk of the change" value={capital(r.risk)} />
            <Fact label="Confidence" value={capital(r.confidence)} />
            <Fact label="Account" value={r.account.name} />
            <Fact label="Account number" value={r.account.id ?? 'Not known'} />
            <Fact
              label={r.regions.length > 1 ? 'Regions' : 'Region'}
              value={r.regions.length > 0 ? r.regions.join(', ') : 'All'}
            />
            <Fact label="Affected resources" value={String(r.resourceCount)} />
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What to do</CardTitle>
          <CardDescription>
            CloudOpt cannot change your account. Someone with access to it carries out these steps.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ol className="list-decimal space-y-2 pl-5 text-sm" data-testid="steps">
            {r.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {r.command && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-4">
                <p className="text-sm font-medium">
                  AWS command{r.command.includes('\n') ? 's' : ''}: check each one before you run it
                </p>
                <CopyButton text={r.command} />
              </div>
              <pre className="bg-muted max-h-72 overflow-auto rounded-md p-4 text-xs leading-relaxed">
                <code>{r.command}</code>
              </pre>
            </div>
          )}
        </CardContent>
      </Card>

      {can(activeTenant.role, 'recommendations:manage') && r.status !== 'resolved' && (
        <Card>
          <CardHeader>
            <CardTitle>Your decision</CardTitle>
            <CardDescription>
              After you mark it as done, the next scan checks it and shows it as fixed or reopens
              it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <RecommendationActions id={r.id} status={r.status} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>What the scan found</CardTitle>
          <CardDescription>
            {r.check} Last seen {formatUtc(r.lastSeenAt)}, first seen {formatUtc(r.firstSeenAt)}.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="resources">
            <thead className="text-muted-foreground border-b text-left text-xs">
              <tr>
                <th className="py-2 pr-4 font-medium">Resource</th>
                <th className="py-2 pr-4 font-medium">Type</th>
                <th className="py-2 pr-4 font-medium">Region</th>
                <th className="py-2 pr-4 font-medium">Finding</th>
                {withSavings && <th className="py-2 text-right font-medium">Saving a month</th>}
              </tr>
            </thead>
            <tbody className="divide-y">
              {r.resources.map((x) => (
                <tr key={x.id} className="align-top">
                  <td className="py-2 pr-4 break-all">
                    {x.id === r.account.id ? r.account.name : (x.name ?? 'No name')}
                    {x.context && <span className="block text-xs">{x.context}</span>}
                    {x.id !== x.name && x.id !== x.arn && (
                      <span className="text-muted-foreground block text-xs">{x.id}</span>
                    )}
                    {x.arn && <span className="text-muted-foreground block text-xs">{x.arn}</span>}
                  </td>
                  <td className="py-2 pr-4">{x.type ?? '—'}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{x.region ?? 'All'}</td>
                  <td className="py-2 pr-4">{x.note}</td>
                  {withSavings && (
                    <td className="py-2 text-right tabular-nums">{money(x.saving) ?? '—'}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {r.resourceCount > r.resources.length && (
            <p className="text-muted-foreground mt-3 text-sm">
              Showing {r.resources.length} of {r.resourceCount}, largest saving first.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-medium break-words">{value}</dd>
    </div>
  );
}
