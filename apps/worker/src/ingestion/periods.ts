/** First day (YYYY-MM-01) of the month `monthsBack` months before `now`'s month, UTC. */
export function monthStart(now: Date, monthsBack = 0): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1))
    .toISOString()
    .slice(0, 10);
}

/**
 * Billing months to (re)load. The first sync backfills three months; later syncs reload the
 * current and previous month, which is where providers restate bills (late usage, credits,
 * month-end finalisation). Oldest first.
 */
export function periodsToSync(now: Date, firstSync: boolean): string[] {
  const count = firstSync ? 3 : 2;
  return Array.from({ length: count }, (_, i) => monthStart(now, count - 1 - i));
}
