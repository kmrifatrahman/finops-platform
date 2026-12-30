import { type CurrencyCosts } from '@finops/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CostOverview, withOther } from './cost-overview';
import { niceMax } from './daily-cost-chart';

const costs: CurrencyCosts = {
  currency: 'USD',
  months: [
    { period: '2026-11-01', billed: '339.2849925302', effective: '330' },
    { period: '2026-12-01', billed: '289.4293426436', effective: '280' },
  ],
  daily: [
    { date: '2026-11-01', effective: '10' },
    { date: '2026-11-02', effective: '10' },
    { date: '2026-12-01', effective: '12' },
    { date: '2026-12-02', effective: '1' },
  ],
  breakdowns: {
    service: [{ name: 'Amazon EC2', current: '254.4', previous: '303.21' }],
    region: [{ name: '', current: '1', previous: '0' }],
    account: [],
  },
};

describe('CostOverview', () => {
  it('shows the months, a like-for-like change and the breakdowns', () => {
    render(<CostOverview costs={costs} />);
    expect(screen.getByTestId('current-month').textContent).toBe('$289.43');
    expect(screen.getByText('$339.28')).toBeTruthy();
    expect(screen.getByText('+20%')).toBeTruthy(); // 1 December against 1 November
    expect(within(screen.getByTestId('costs-services')).getByText('$254.40')).toBeTruthy();
    expect(within(screen.getByTestId('costs-regions')).getByText(/^No region/)).toBeTruthy();
  });

  it('names the day and its cost when pointed at', () => {
    const { container } = render(<CostOverview costs={costs} />);
    const day = container.querySelector('[data-day="2026-12-01"]');
    if (!day) throw new Error('no bar');
    fireEvent.mouseEnter(day);
    expect(screen.getByTestId('day-detail').textContent).toBe('1 Dec 2026: $12.00');
  });
});

describe('withOther', () => {
  it('adds up what is not shown, so the total stays complete', () => {
    const rows = [5, 3, 2, 1].map((n) => ({
      name: `s${String(n)}`,
      current: String(n),
      previous: '1',
    }));
    expect(withOther(rows, 2).at(-1)).toMatchObject({ name: 'Other (2)' });
    expect(Number(withOther(rows, 2).at(-1)?.current)).toBe(3);
    expect(withOther(rows, 4)).toEqual(rows);
  });
});

describe('niceMax', () => {
  it('rounds the axis up', () => {
    expect([0, 7, 12, 21, 260].map(niceMax)).toEqual([1, 10, 20, 25, 500]);
  });
});
