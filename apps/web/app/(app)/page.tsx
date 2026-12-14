import { membersSchema, ROLE_LABELS } from '@finops/contracts';
import { Cloud } from 'lucide-react';
import { ApiStatusDetails } from '@/components/api-status';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

const KPIS = [
  'Month-to-date spend',
  'Forecast (month end)',
  'Potential monthly savings',
  'Open recommendations',
];

export default async function DashboardPage() {
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) return null; // the layout asks the user to create an organisation
  const { members } = await apiCall(current.session, '/tenants/current/members', membersSchema, {
    tenantId: activeTenant.tenantId,
  });

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{activeTenant.tenantName}</h1>
        <p className="text-muted-foreground text-sm">
          Your multi-cloud cost overview. Figures appear once a cloud account is connected.
        </p>
      </div>

      <section aria-label="Key figures" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {KPIS.map((title) => (
          <Card key={title} className="gap-2">
            <CardHeader>
              <CardDescription>{title}</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-semibold">—</p>
              <p className="text-muted-foreground text-xs">No data yet</p>
            </CardContent>
          </Card>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <Cloud className="text-muted-foreground size-10" aria-hidden />
            <h2 className="text-lg font-semibold">Connect your first cloud account</h2>
            <p className="text-muted-foreground max-w-md text-sm">
              Link AWS, Azure or GCP with read-only access to start seeing costs, trends and savings
              recommendations.
            </p>
            <Button disabled>Connect a cloud account (coming soon)</Button>
          </CardContent>
        </Card>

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
