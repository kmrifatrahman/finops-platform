'use client';

import { type RecommendationList } from '@finops/contracts';
import { ScanSearch, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect } from 'react';
import { type ActionState, startScan } from '@/app/(app)/recommendations/actions';
import { formatUtc } from '@/lib/time';
import { Button } from '@/components/ui/button';

const POLL_MS = 3_000;
const number = (n: number) => n.toLocaleString('en-US');

/** What the latest scans covered, what they could not read, and the "Scan now" button. */
export function ScanPanel({
  scans,
  canScan,
}: {
  scans: RecommendationList['scans'];
  canScan: boolean;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<ActionState>(startScan, {});
  const active = scans.some((s) => s.status === 'queued' || s.status === 'running');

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
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <ul className="flex flex-col gap-1" data-testid="scans">
          {scans.length === 0 && <li>Not scanned yet. Scans also run once a day.</li>}
          {scans.map((s) => (
            <li key={s.id}>
              <span className="font-medium">{s.connectionName}</span>
              {s.accountId && <span className="text-muted-foreground"> ({s.accountId})</span>}:{' '}
              {s.status === 'succeeded' &&
                `scanned ${formatUtc(s.finishedAt ?? s.createdAt)}, ${number(s.resourcesScanned)} resources in ${number(s.regionsScanned)} ${s.regionsScanned === 1 ? 'region' : 'regions'}, ${number(s.checksRun)} checks`}
              {s.status === 'queued' && 'waiting to be scanned'}
              {s.status === 'running' && 'scanning…'}
              {s.status === 'failed' && 'last scan failed'}
              {s.source === 'sample' && (
                <span className="text-muted-foreground"> · Sample data (development)</span>
              )}
              {s.error && <p className="text-destructive max-w-2xl">{s.error}</p>}
            </li>
          ))}
        </ul>
        {canScan && (
          <form action={action}>
            <Button type="submit" size="sm" disabled={pending || active}>
              <ScanSearch aria-hidden />
              {active ? 'Scanning…' : 'Scan now'}
            </Button>
          </form>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-destructive">
          {state.error}
        </p>
      )}
      {scans
        .filter((s) => s.gaps.length > 0)
        .map((s) => (
          <details
            key={s.id}
            className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900"
          >
            <summary className="cursor-pointer font-medium">
              <TriangleAlert className="mr-2 inline size-4" aria-hidden />
              {s.connectionName}: some things could not be checked
            </summary>
            <ul className="mt-2 list-disc space-y-1 pl-6">
              {s.gaps.map((g) => (
                <li key={`${g.area} ${g.reason}`}>
                  <span className="font-medium">{g.area}</span>
                  {g.regions.length > 0 && ` (${g.regions.join(', ')})`}: {g.reason}
                </li>
              ))}
            </ul>
          </details>
        ))}
    </div>
  );
}
