'use client';

import { type ConnectionCheck, type ConnectionCheckItem } from '@finops/contracts';
import { CircleCheck, CircleX, Clock, ListChecks, Minus, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect } from 'react';
import { checkConnection, type SyncState } from '@/app/(app)/connections/actions';
import { Button } from '@/components/ui/button';
import { formatUtc } from '@/lib/time';

const ITEM: Record<ConnectionCheckItem['id'], string> = {
  access: 'Access to the account',
  bills: 'Bills',
  settings: 'Resource settings',
};
const STATUS: Record<
  ConnectionCheckItem['status'],
  { label: string; icon: typeof Clock; className: string }
> = {
  passed: { label: 'OK', icon: CircleCheck, className: 'text-emerald-600' },
  waiting: { label: 'Waiting', icon: Clock, className: 'text-amber-600' },
  warning: { label: 'Incomplete', icon: TriangleAlert, className: 'text-amber-600' },
  failed: { label: 'Problem', icon: CircleX, className: 'text-destructive' },
  skipped: { label: 'Not checked', icon: Minus, className: 'text-muted-foreground' },
};
const ACTIVE_POLL_MS = 2_000;
const SETUP_POLL_MS = 30_000;

/** The latest connection check and the button that starts one. */
export function CheckPanel({
  connectionId,
  check,
  waiting,
  canManage,
}: {
  connectionId: string;
  check: ConnectionCheck | null;
  /** The customer has not finished the setup yet, so CloudOpt also looks by itself. */
  waiting: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<SyncState, FormData>(checkConnection, {});
  const active = check !== null && check.status !== 'done';

  useEffect(() => {
    if (!active && !waiting) return;
    const timer = setInterval(
      () => {
        router.refresh();
      },
      active ? ACTIVE_POLL_MS : SETUP_POLL_MS,
    );
    return () => {
      clearInterval(timer);
    };
  }, [active, waiting, router]);

  // Our own early looks find nothing until the customer is done; that is not a problem to show.
  const notYet =
    waiting &&
    check?.automatic &&
    check.items.some((i) => i.id === 'access' && i.status === 'failed');
  const items = notYet ? [] : (check?.items ?? []);
  const checkedAt = check?.finishedAt ? formatUtc(check.finishedAt) : null;

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p data-testid="check-summary">
          {active
            ? 'Checking…'
            : notYet
              ? `Not connected yet (last looked ${checkedAt ?? ''}). CloudOpt looks again every few minutes.`
              : checkedAt
                ? `Checked ${checkedAt}`
                : 'Not checked yet.'}
          {check?.source === 'sample' && (
            <span className="text-muted-foreground"> · Sample data (development)</span>
          )}
        </p>
        {canManage && (
          <form action={action}>
            <input type="hidden" name="id" value={connectionId} />
            <Button type="submit" size="sm" disabled={pending || active}>
              <ListChecks aria-hidden />
              {active ? 'Checking…' : 'Check connection'}
            </Button>
          </form>
        )}
      </div>
      {(state.error ?? (active ? null : check?.error)) && (
        <p role="alert" className="text-destructive">
          {state.error ?? check?.error}
        </p>
      )}
      {items.length > 0 && !check?.error && (
        <ul className="flex flex-col gap-3" data-testid="check-items">
          {items.map((i) => {
            const { label, icon: Icon, className } = STATUS[i.status];
            return (
              <li key={i.id} className="flex gap-3">
                <Icon className={`mt-0.5 size-4 shrink-0 ${className}`} aria-hidden />
                <div className="min-w-0">
                  <p className="font-medium">
                    {ITEM[i.id]}: {label}
                  </p>
                  <p className="text-muted-foreground break-words">{i.message}</p>
                  {i.missing.length > 0 && (
                    <p className="mt-1 break-words">
                      Missing permissions: <code className="text-xs">{i.missing.join(', ')}</code>
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
