import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiStatusBadge, ApiStatusDetails } from './api-status';

const BASE = 'http://api.test';

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const up = { status: 'up', latencyMs: 2 } as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ApiStatusBadge', () => {
  it('shows operational when the API is ready', async () => {
    const fetchMock = mockFetch(200, {
      status: 'ready',
      checks: { postgres: up, clickhouse: up, redis: up },
    });
    renderWithClient(<ApiStatusBadge baseUrl={BASE} />);
    expect(await screen.findByText('API operational')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`${BASE}/health/ready`, expect.anything());
  });

  it('shows degraded and names the failing dependency on 503', async () => {
    mockFetch(503, {
      status: 'not_ready',
      checks: {
        postgres: up,
        clickhouse: { status: 'down', latencyMs: 2000, error: 'timeout' },
        redis: up,
      },
    });
    renderWithClient(<ApiStatusBadge baseUrl={BASE} />);
    const badge = await screen.findByText('API degraded');
    expect(badge).toHaveAttribute('title', 'Down: ClickHouse');
  });

  it('shows unreachable when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    renderWithClient(<ApiStatusBadge baseUrl={BASE} />);
    expect(await screen.findByText('API unreachable')).toBeInTheDocument();
  });

  it('says rate limited, not unreachable, on 429', async () => {
    mockFetch(429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' });
    renderWithClient(<ApiStatusBadge baseUrl={BASE} />);
    expect(await screen.findByText('Rate limited')).toBeInTheDocument();
    expect(screen.queryByText('API unreachable')).not.toBeInTheDocument();
  });

  it('treats a body that breaks the contract as an error', async () => {
    mockFetch(200, { status: 'ready' });
    renderWithClient(<ApiStatusBadge baseUrl={BASE} />);
    expect(await screen.findByText('API unreachable')).toBeInTheDocument();
  });
});

describe('ApiStatusDetails', () => {
  it('lists each dependency with its state', async () => {
    mockFetch(503, {
      status: 'not_ready',
      checks: {
        postgres: up,
        clickhouse: up,
        redis: { status: 'down', latencyMs: 5, error: 'unavailable' },
      },
    });
    renderWithClient(<ApiStatusDetails baseUrl={BASE} />);
    expect(await screen.findByText('Redis')).toBeInTheDocument();
    expect(screen.getByText('Down (unavailable)')).toBeInTheDocument();
    expect(screen.getAllByText('Up · 2 ms')).toHaveLength(2);
  });
});
