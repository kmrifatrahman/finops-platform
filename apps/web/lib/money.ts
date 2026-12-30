const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']; // prettier-ignore

/** "December 2026" from YYYY-MM-DD; the same on server and client (no locale or time zone). */
export const monthName = (iso: string) =>
  `${MONTHS[Number(iso.slice(5, 7)) - 1] ?? '?'} ${iso.slice(0, 4)}`;

/** "3 Dec 2026" */
export const dayName = (iso: string) =>
  `${String(Number(iso.slice(8, 10)))} ${(MONTHS[Number(iso.slice(5, 7)) - 1] ?? '?').slice(0, 3)} ${iso.slice(0, 4)}`;

export function formatMoney(amount: string | number, currency: string): string {
  const value = Number(amount);
  // Never "-$0.00" for a rounding remainder.
  const rounded = Math.abs(value) < 0.005 ? 0 : value;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(rounded);
}

/** Change against an earlier amount, e.g. "+12%"; null when there is nothing to compare with. */
export function formatChange(current: number, previous: number): string | null {
  if (previous <= 0.005) return null;
  const percent = Math.round(((current - previous) / previous) * 100);
  return `${percent > 0 ? '+' : ''}${String(percent)}%`;
}

/**
 * The same number of days of the latest and the previous month, so an unfinished month is compared
 * fairly. The newest day of an unfinished month is left out: its costs are still coming in.
 */
export function sameDays(
  daily: { date: string; effective: string }[],
  current: string,
  previous: string,
) {
  const month = (period: string) => daily.filter((d) => d.date.startsWith(period.slice(0, 7)));
  const newest = Number(month(current).at(-1)?.date.slice(8, 10) ?? 0);
  const monthEnd = new Date(
    Date.UTC(Number(current.slice(0, 4)), Number(current.slice(5, 7)), 0),
  ).getUTCDate();
  const days = newest === monthEnd ? newest : Math.max(0, newest - 1);
  // A finished month is compared whole, also with a longer month before it.
  const last = newest === monthEnd ? 31 : days;
  const sum = (period: string) =>
    month(period)
      .filter((d) => Number(d.date.slice(8, 10)) <= last)
      .reduce((total, d) => total + Number(d.effective), 0);
  return { days, complete: newest === monthEnd, current: sum(current), previous: sum(previous) };
}
