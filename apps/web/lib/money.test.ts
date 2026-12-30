import { describe, expect, it } from 'vitest';
import { dayName, formatChange, formatMoney, monthName, sameDays } from './money';

describe('money', () => {
  it('formats amounts and dates', () => {
    expect(formatMoney('1234.5678', 'USD')).toBe('$1,234.57');
    expect(formatMoney('-0.0000000001', 'USD')).toBe('$0.00');
    expect(formatMoney('-33.19', 'USD')).toBe('-$33.19');
    expect(monthName('2026-12-01')).toBe('December 2026');
    expect(dayName('2026-12-03')).toBe('3 Dec 2026');
  });

  it('shows a change only when there is something to compare with', () => {
    expect(formatChange(110, 100)).toBe('+10%');
    expect(formatChange(50, 100)).toBe('-50%');
    expect(formatChange(10, 0)).toBeNull();
  });

  it('compares an unfinished month with the same days of the month before', () => {
    const daily = [
      { date: '2026-11-01', effective: '1' },
      { date: '2026-11-02', effective: '2' },
      { date: '2026-11-30', effective: '50' },
      { date: '2026-12-01', effective: '3' },
      { date: '2026-12-02', effective: '4' },
      { date: '2026-12-03', effective: '0.1' }, // today, still coming in
    ];
    expect(sameDays(daily, '2026-12-01', '2026-11-01')).toEqual({
      days: 2,
      complete: false,
      current: 7,
      previous: 3,
    });
  });

  it('compares a finished month with the whole month before', () => {
    const daily = [
      { date: '2026-10-31', effective: '5' },
      { date: '2026-11-30', effective: '4' },
    ];
    expect(sameDays(daily, '2026-11-01', '2026-10-01')).toMatchObject({
      complete: true,
      current: 4,
      previous: 5,
    });
  });
});
