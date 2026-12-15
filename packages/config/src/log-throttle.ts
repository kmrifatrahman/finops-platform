import { errorMessage } from './error-message.js';

export interface ThrottledFields {
  err: string;
  /** How many identical errors were dropped since this one was last written. */
  suppressed?: number;
}

/**
 * Returns an error handler that writes a repeating error once, then at most once per window with
 * how many were suppressed. While Redis or a database is down, every client retries every second
 * or so; without this the log (and the log bill) fills with identical lines.
 */
export function throttledErrorLog(
  write: (fields: ThrottledFields) => void,
  { windowMs = 60_000, now = Date.now }: { windowMs?: number; now?: () => number } = {},
): (error: unknown) => void {
  const seen = new Map<string, { loggedAt: number; suppressed: number }>();
  return (error) => {
    const err = errorMessage(error);
    const entry = seen.get(err);
    const t = now();
    if (entry && t - entry.loggedAt < windowMs) {
      entry.suppressed += 1;
      return;
    }
    const suppressed = entry?.suppressed ?? 0;
    seen.set(err, { loggedAt: t, suppressed: 0 });
    write(suppressed > 0 ? { err, suppressed } : { err });
  };
}
