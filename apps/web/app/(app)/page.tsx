import { costSummarySchema, membersSchema, ROLE_LABELS } from '@finops/contracts';
import { Cloud } from 'lucide-react';
import Link from 'next/link';
import { ApiStatusDetails } from '@/components/api-status';
import { CostOverview } from '@/components/cost-overview';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

export default async function DashboardPage() {
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) return null; // the layout asks the user to create an organisation
  const opts = { tenantId: activeTenant.tenantId };
  const [{ members }, summary] = await Promise.all([
    apiCall(current.session, '/tenants/current/members', membersSchema, opts),
    apiCall(current.session, '/costs/summary', costSummarySchema, opts),
  ]);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{activeTenant.tenantName}</h1>
        <p className="text-muted-foreground text-sm">Your multi-cloud cost overview.</p>
      </div>

      {summary.currencies.map((costs) => (
        <CostOverview key={costs.currency} costs={costs} />
      ))}

      <div className="grid gap-4 lg:grid-cols-3">
        {summary.currencies.length === 0 && (
          <Card className="lg:col-span-2">
            <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
              <Cloud className="text-muted-foreground size-10" aria-hidden />
              <h2 className="text-lg font-semibold">No cost data yet</h2>
              <p className="text-muted-foreground max-w-md text-sm">
                Connect AWS, Azure or Google Cloud with read-only access. Costs appear here after
                the first sync.
              </p>
              <Button asChild>
                <Link href="/connections">Go to cloud connections</Link>
              </Button>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Members</CardTitle>
            <CardDescription>People with access to {activeTenant.tenantName}.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm" data-testid="members">
              {members.map((m) => (
                <li key={m.userId} className="flex items-center justify-between gap-2 py-2">
                  <span className="truncate">{m.displayName ?? m.email ?? m.userId}</span>
                  <span className="text-muted-foreground shrink-0">{ROLE_LABELS[m.role]}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Platform status</CardTitle>
            <CardDescription>Live readiness of the API and its data stores.</CardDescription>
          </CardHeader>
          <CardContent>
            <ApiStatusDetails />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
