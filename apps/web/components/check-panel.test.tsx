import { type ConnectionCheck } from '@finops/contracts';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckPanel } from './check-panel';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/(app)/connections/actions', () => ({ checkConnection: vi.fn(() => ({})) }));

const check = (overrides: Partial<ConnectionCheck> = {}): ConnectionCheck => ({
  status: 'done',
  source: 'cloud',
  automatic: false,
  items: [
    { id: 'access', status: 'failed', message: 'CloudOpt cannot take on the role.', missing: [] },
    { id: 'settings', status: 'warning', message: 'Partly.', missing: ['rds:DescribeDBInstances'] },
  ],
  error: null,
  requestedAt: '2026-12-31T10:00:00.000Z',
  finishedAt: '2026-12-31T10:00:05.000Z',
  ...overrides,
});
const props = { connectionId: 'c1', waiting: false, canManage: true };

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('CheckPanel', () => {
  it('shows each result with the missing permissions', () => {
    render(<CheckPanel {...props} check={check()} />);
    expect(screen.getByTestId('check-items')).toHaveTextContent('Access to the account: Problem');
    expect(screen.getByText('rds:DescribeDBInstances')).toBeInTheDocument();
  });
  it('does not present its own early look as a problem, but does after a click', () => {
    const { rerender } = render(
      <CheckPanel {...props} waiting check={check({ automatic: true })} />,
    );
    expect(screen.getByTestId('check-summary')).toHaveTextContent('Not connected yet');
    expect(screen.queryByTestId('check-items')).toBeNull();
    rerender(<CheckPanel {...props} waiting check={check()} />);
    expect(screen.getByTestId('check-items')).toBeInTheDocument();
  });
  it('refreshes while a check runs, and hides the button from Viewers', () => {
    render(<CheckPanel {...props} canManage={false} check={check({ status: 'running' })} />);
    expect(screen.queryByRole('button')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
