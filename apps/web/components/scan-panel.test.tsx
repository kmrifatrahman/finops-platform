import { type RecommendationList } from '@finops/contracts';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecommendationActions } from './recommendation-actions';
import { ScanPanel } from './scan-panel';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/app/(app)/recommendations/actions', () => ({
  startScan: vi.fn(() => ({})),
  setStatus: vi.fn(() => ({})),
}));

const scan = (
  over: Partial<RecommendationList['scans'][number]>,
): RecommendationList['scans'][number] => ({
  id: 'e0000000-0000-4000-8000-000000000001',
  connectionId: 'c0000000-0000-4000-8000-0000000000a1',
  connectionName: 'AWS prod',
  accountId: '123456789012',
  trigger: 'manual',
  source: 'cloud',
  status: 'succeeded',
  resourcesScanned: 1234,
  regionsScanned: 17,
  checksRun: 43,
  gaps: [],
  error: null,
  createdAt: '2026-12-31T10:00:00.000Z',
  finishedAt: '2026-12-31T10:01:00.000Z',
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ScanPanel', () => {
  it('says what was covered and what could not be checked', () => {
    const gaps = [{ area: 'IAM users', regions: [], reason: 'No permission.' }];
    render(<ScanPanel scans={[scan({ gaps })]} canScan />);
    expect(screen.getByTestId('scans')).toHaveTextContent(
      'AWS prod (123456789012): scanned 2026-12-31 10:01 UTC, 1,234 resources in 17 regions, 43 checks',
    );
    expect(screen.getByText(/some things could not be checked/)).toBeInTheDocument();
    expect(screen.getByText(/No permission\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scan now' })).toBeEnabled();
  });

  it('refreshes while a scan runs, and hides the button from others', () => {
    const { rerender } = render(<ScanPanel scans={[scan({ status: 'running' })]} canScan />);
    expect(screen.getByRole('button', { name: 'Scanning…' })).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<ScanPanel scans={[scan({ status: 'failed', error: 'Sign in again.' })]} canScan={false} />); // prettier-ignore
    expect(screen.getByText('Sign in again.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('RecommendationActions', () => {
  it('offers only what makes sense, and nothing once a scan confirmed the fix', () => {
    const names = () => screen.queryAllByRole('button').map((b) => b.textContent);
    const { rerender } = render(<RecommendationActions id="x" status="open" />);
    expect(names()).toEqual(['Accept', 'Mark as done', 'Snooze 30 days', 'Dismiss']);
    rerender(<RecommendationActions id="x" status="dismissed" />);
    expect(names()).toEqual(['Reopen']);
    rerender(<RecommendationActions id="x" status="resolved" />);
    expect(names()).toEqual([]);
  });
});
