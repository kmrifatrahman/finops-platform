import { describe, expect, it } from 'vitest';
import { monthStart, periodsToSync } from './periods.js';

describe('periodsToSync', () => {
  const now = new Date('2026-01-10T08:00:00Z');

  it('backfills three months on the first sync, oldest first', () => {
    expect(periodsToSync(now, true)).toEqual(['2025-11-01', '2025-12-01', '2026-01-01']);
  });

  it('reloads the current and previous month afterwards (restatements)', () => {
    expect(periodsToSync(now, false)).toEqual(['2025-12-01', '2026-01-01']);
  });

  it('uses UTC month boundaries', () => {
    expect(monthStart(new Date('2026-03-31T23:30:00-05:00'))).toBe('2026-04-01');
  });
});
