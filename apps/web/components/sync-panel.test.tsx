import { type IngestionRun } from '@finops/contracts';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatUtc } from '@/lib/time';
import { formatMonth, SyncPanel } from './sync-panel';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
// The real action runs on the server; the panel only needs a function to post to.
vi.mock('@/app/(app)/connections/actions', () => ({ syncConnection: vi.fn(() => ({})) }));

const run = (overrides: Partial<IngestionRun>): IngestionRun => ({
  id: 'e0000000-0000-4000-8000-000000000001',
  connectionId: 'c0000000-0000-4000-8000-0000000000a1',
  trigger: 'schedule',
  source: 'sample',
  status: 'succeeded',
  periods: ['2026-11-01', '2026-12-01'],
  rowsLoaded: 12480,
  attempts: 1,
  error: null,
  createdAt: '2026-12-15T10:19:30.000Z',
  startedAt: '2026-12-15T10:19:31.000Z',
  finishedAt: '2026-12-15T10:19:40.000Z',
  ...overrides,
});

const props = {
  connectionId: 'c0000000-0000-4000-8000-0000000000a1',
  lastSyncAt: '2026-12-15T10:19:40.000Z',
  canManage: true,
};

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('SyncPanel', () => {
  it('shows the last sync, that the data is sample data, and the run history', () => {
    render(<SyncPanel {...props} runs={[run({})]} />);
    expect(screen.getByTestId('last-sync')).toHaveTextContent(
      'Last sync: 2026-12-15 10:19 UTC · Sample data (development)',
    );
    const table = screen.getByTestId('runs');
    expect(table).toHaveTextContent('Scheduled');
    expect(table).toHaveTextContent('Nov 2026, Dec 2026');
    expect(table).toHaveTextContent('12,480');
    expect(table).toHaveTextContent('Done');
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeEnabled();
  });

  it('while a sync is running: disables the button and refreshes every few seconds', () => {
    render(
      <SyncPanel {...props} runs={[run({ status: 'running', periods: [], rowsLoaded: 0 })]} />,
    );
    expect(screen.getByRole('button', { name: 'Syncing…' })).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(6_000);
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not poll when nothing is in progress', () => {
    render(<SyncPanel {...props} runs={[run({})]} />);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows failures, and hides the button from members who cannot manage', () => {
    render(
      <SyncPanel
        {...props}
        canManage={false}
        lastSyncAt={null}
        runs={[run({ status: 'failed', error: 'Access denied to the export bucket' })]}
      />,
    );
    expect(screen.getByTestId('last-sync')).toHaveTextContent('Not synced yet.');
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('Access denied to the export bucket')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('formatting', () => {
  it('is the same on server and client', () => {
    expect(formatUtc('2026-01-05T23:59:59.000Z')).toBe('2026-01-05 23:59 UTC');
    expect(formatMonth('2026-01-01')).toBe('Jan 2026');
  });
});
