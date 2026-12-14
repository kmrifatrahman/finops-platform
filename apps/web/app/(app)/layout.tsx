import { Bell, ChartLine, Cloud, LayoutDashboard, Lightbulb, LogOut, Settings } from 'lucide-react';
import type { ReactNode } from 'react';
import { ApiStatusBadge } from '@/components/api-status';
import { CreateOrganisationForm } from '@/components/create-organisation-form';
import { TenantSwitcher } from '@/components/tenant-switcher';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getAppContext } from '@/lib/server/app-context';

const NAV = [
  { label: 'Dashboard', icon: LayoutDashboard, href: '/', ready: true },
  { label: 'Cost explorer', icon: ChartLine, ready: false },
  { label: 'Recommendations', icon: Lightbulb, ready: false },
  { label: 'Cloud connections', icon: Cloud, ready: false },
  { label: 'Budgets & alerts', icon: Bell, ready: false },
  { label: 'Settings', icon: Settings, ready: false },
];

function SignOutButton() {
  return (
    <form action="/auth/sign-out" method="post">
      <Button type="submit" variant="ghost" size="sm">
        <LogOut aria-hidden />
        Sign out
      </Button>
    </form>
  );
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { me, activeTenant } = await getAppContext();
  const userLabel = me.user.email ?? me.user.displayName ?? 'Signed in';

  if (!activeTenant) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>Create your first organisation</CardTitle>
            <CardDescription>
              An organisation holds your cloud connections, costs and team. You will be its Owner.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <CreateOrganisationForm />
            <div className="text-muted-foreground flex items-center justify-between text-xs">
              <span>Signed in as {userLabel}</span>
              <SignOutButton />
            </div>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <div className="flex min-h-screen">
      <aside className="bg-muted/40 hidden w-60 shrink-0 border-r md:block">
        <div className="flex h-14 items-center border-b px-5 font-semibold">CloudOpt</div>
        <nav aria-label="Main" className="flex flex-col gap-1 p-3 text-sm">
          {NAV.map(({ label, icon: Icon, href, ready }) =>
            ready ? (
              <a
                key={label}
                href={href}
                aria-current="page"
                className="bg-accent flex items-center gap-2 rounded-md px-3 py-2 font-medium"
              >
                <Icon className="size-4" aria-hidden />
                {label}
              </a>
            ) : (
              <span
                key={label}
                aria-disabled="true"
                className="text-muted-foreground flex items-center gap-2 rounded-md px-3 py-2"
              >
                <Icon className="size-4" aria-hidden />
                {label}
                <Badge variant="outline" className="ml-auto">
                  Soon
                </Badge>
              </span>
            ),
          )}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between gap-4 border-b px-6">
          <TenantSwitcher memberships={me.memberships} activeTenantId={activeTenant.tenantId} />
          <div className="flex items-center gap-3">
            <ApiStatusBadge />
            <span className="text-muted-foreground hidden text-sm sm:inline" data-testid="user">
              {userLabel}
            </span>
            <SignOutButton />
          </div>
        </header>
        <main className="flex-1 p-6">{children}</main>
      </div>
    </div>
  );
}
