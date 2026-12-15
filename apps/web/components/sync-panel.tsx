'use client';

import { type IngestionRun } from '@finops/contracts';
import { RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect } from 'react';
import { type SyncState, syncConnection } from '@/app/(app)/connections/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const STATUS: Record<
  IngestionRun['status'],
  { label: string; variant: 'secondary' | 'success' | 'destructive' | 'warning' }
> = {
  queued: { label: 'Queued', variant: 'secondary' },
  running: { label: 'Running', variant: 'warning' },
  succeeded: { label: 'Done', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Same text on server and client (no locale or time-zone differences during hydration). */
export const formatUtc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
export const formatMonth = (period: string) =>
  `${MONTHS[Number(period.slice(5, 7)) - 1] ?? '?'} ${period.slice(0, 4)}`;

const POLL_MS = 3_000;

export function SyncPanel({
  connectionId,
  lastSyncAt,
  runs,
  canManage,
}: {
  connectionId: string;
  lastSyncAt: string | null;
  runs: IngestionRun[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<SyncState, FormData>(syncConnection, {});
  const active = runs.some((r) => r.status === 'queued' || r.status === 'running');
  const sample = runs.find((r) => r.source)?.source === 'sample';

  // While a run is queued or running, refresh the server data every few seconds.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      router.refresh();
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [active, router]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm" data-testid="last-sync">
          {lastSyncAt ? `Last sync: ${formatUtc(lastSyncAt)}` : 'Not synced yet.'}
          {sample && <span className="text-muted-foreground"> · Sample data (development)</span>}
        </p>
        {canManage && (
          <form action={action}>
            <input type="hidden" name="id" value={connectionId} />
            <Button type="submit" size="sm" disabled={pending || active}>
              <RefreshCw aria-hidden className={active ? 'animate-spin' : undefined} />
              {active ? 'Syncing…' : 'Sync now'}
            </Button>
          </form>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-destructive text-sm">
          {state.error}
        </p>
      )}
      {runs.length === 0 ? (
        <p className="text-muted-foreground text-sm">No syncs yet. Syncs also run automatically.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="runs">
            <thead className="text-muted-foreground border-b text-xs">
              <tr>
                <th className="py-2 pr-4 font-medium">Requested</th>
                <th className="py-2 pr-4 font-medium">Trigger</th>
                <th className="py-2 pr-4 font-medium">Months</th>
                <th className="py-2 pr-4 text-right font-medium">Rows</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-b last:border-0 align-top">
                  <td className="py-2 pr-4 whitespace-nowrap">{formatUtc(run.createdAt)}</td>
                  <td className="py-2 pr-4">{run.trigger === 'manual' ? 'Manual' : 'Scheduled'}</td>
                  <td className="py-2 pr-4">{run.periods.map(formatMonth).join(', ') || '—'}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">
                    {run.rowsLoaded.toLocaleString('en-US')}
                  </td>
                  <td className="py-2">
                    <Badge variant={STATUS[run.status].variant}>{STATUS[run.status].label}</Badge>
                    {run.error && (
                      <p className="text-destructive mt-1 max-w-md text-xs break-words">
                        {run.error}
                      </p>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
