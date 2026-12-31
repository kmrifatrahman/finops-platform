import { can } from '@finops/auth';
import { cloudAccountId, connectionListSchema, PROVIDER_LABELS } from '@finops/contracts';
import { Cloud, Plus } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ConnectionStatusBadge } from '@/components/connection-status';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

export const metadata: Metadata = { title: 'Cloud connections' };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB') : 'Never');

export default async function ConnectionsPage() {
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) return null;
  const { connections } = await apiCall(current.session, '/connections', connectionListSchema, {
    tenantId: activeTenant.tenantId,
  });
  const canManage = can(activeTenant.role, 'connections:manage');

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Cloud connections</h1>
          <p className="text-muted-foreground text-sm">
            Read-only links to your AWS accounts, Azure subscriptions and Google Cloud billing
            accounts.
          </p>
        </div>
        {canManage && (
          <Button asChild>
            <Link href="/connections/new">
              <Plus aria-hidden />
              Add connection
            </Link>
          </Button>
        )}
      </div>

      {connections.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <Cloud className="text-muted-foreground size-10" aria-hidden />
            <h2 className="text-lg font-semibold">No cloud connections yet</h2>
            <p className="text-muted-foreground max-w-md text-sm">
              {canManage
                ? 'Add a connection to start bringing in cost data. CloudOpt only ever gets read access.'
                : 'Ask an Owner or Admin of this organisation to add one.'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card className="py-0">
          <table className="w-full text-sm" data-testid="connections">
            <thead className="text-muted-foreground border-b text-left">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Provider</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Last sync</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {connections.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-3">
                    <Link href={`/connections/${c.id}`} className="font-medium hover:underline">
                      {c.name}
                    </Link>
                    <span className="text-muted-foreground block text-xs">{cloudAccountId(c)}</span>
                  </td>
                  <td className="px-4 py-3">{PROVIDER_LABELS[c.provider]}</td>
                  <td className="px-4 py-3">
                    <ConnectionStatusBadge status={c.status} />
                  </td>
                  <td className="text-muted-foreground px-4 py-3">{when(c.lastSyncAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
