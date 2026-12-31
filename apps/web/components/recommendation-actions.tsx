'use client';

import { type RecommendationStatus } from '@finops/contracts';
import { useActionState } from 'react';
import { type ActionState, setStatus } from '@/app/(app)/recommendations/actions';
import { Button } from '@/components/ui/button';

type Settable = Exclude<RecommendationStatus, 'resolved'>;
const LABEL: Record<Settable, string> = {
  accepted: 'Accept',
  implemented: 'Mark as done',
  snoozed: 'Snooze 30 days',
  dismissed: 'Dismiss',
  open: 'Reopen',
};
const NEXT: Record<Settable, Settable[]> = {
  open: ['accepted', 'implemented', 'snoozed', 'dismissed'],
  accepted: ['implemented', 'snoozed', 'dismissed', 'open'],
  snoozed: ['open', 'accepted', 'dismissed'],
  dismissed: ['open'],
  implemented: ['open'],
};

/** Buttons for what a person can decide. "Fixed" is only ever set by a scan. */
export function RecommendationActions({
  id,
  status,
}: {
  id: string;
  status: RecommendationStatus;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setStatus, {});
  if (status === 'resolved') return null;
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <label className="flex flex-col gap-1 text-sm">
        Note (optional)
        <input
          name="note"
          maxLength={500}
          placeholder="For example: agreed with the web team"
          className="border-input rounded-md border bg-transparent px-3 py-2"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {NEXT[status].map((next, i) => (
          <Button
            key={next}
            type="submit"
            name="status"
            value={next}
            size="sm"
            variant={i === 0 ? 'default' : 'outline'}
            disabled={pending}
          >
            {LABEL[next]}
          </Button>
        ))}
      </div>
      {state.error && (
        <p role="alert" className="text-destructive text-sm">
          {state.error}
        </p>
      )}
    </form>
  );
}
