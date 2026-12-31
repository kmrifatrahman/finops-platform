import { type RecommendationStatus } from '@finops/contracts';

/** What is already stored about a finding. */
export interface KnownRecommendation {
  key: string;
  ruleId: string;
  status: RecommendationStatus;
  snoozedUntil: Date | null;
  resourceCount: number;
  resources: { id: string }[];
}

export interface StatusChange {
  status: RecommendationStatus;
  note: string | null;
}

/**
 * How a scan changes the status of something it found again; null keeps it as it is. A decision to
 * dismiss or snooze covers the resources seen then: a new one brings the recommendation back.
 */
export function whenFoundAgain(
  known: KnownRecommendation,
  found: { resourceCount: number; resources: { id: string }[] },
  now: Date,
): StatusChange | null {
  switch (known.status) {
    case 'open':
    case 'accepted':
      return null;
    case 'resolved':
      return { status: 'open', note: 'Found again by a scan after it was fixed.' };
    case 'implemented':
      return { status: 'open', note: 'Marked as done, but the latest scan still found it.' };
    case 'snoozed':
    case 'dismissed': {
      if (known.status === 'snoozed' && known.snoozedUntil && known.snoozedUntil <= now) {
        return { status: 'open', note: 'The snooze period is over.' };
      }
      // A list that was cut off cannot tell which resources are new.
      if (known.resourceCount > known.resources.length) return null;
      const before = new Set(known.resources.map((r) => r.id));
      return found.resources.some((r) => !before.has(r.id))
        ? { status: 'open', note: 'A scan found more affected resources.' }
        : null;
    }
  }
}

/**
 * Whether something a scan no longer finds counts as fixed. Not when the scan could not read all it
 * needed. A dismissed recommendation stays dismissed, so the decision is remembered.
 */
export function isFixed(known: KnownRecommendation, incompleteRules: ReadonlySet<string>): boolean {
  return (
    known.status !== 'resolved' &&
    known.status !== 'dismissed' &&
    !incompleteRules.has(known.ruleId)
  );
}
