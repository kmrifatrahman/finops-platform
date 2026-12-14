'use client';

import { type DependencyName, type Readiness, readinessSchema } from '@finops/contracts';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleX, LoaderCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { apiBaseUrl } from '@/lib/csp';

export const READINESS_POLL_MS = 15_000;

const DEPENDENCY_LABELS: Record<DependencyName, string> = {
  postgres: 'PostgreSQL',
  clickhouse: 'ClickHouse',
  redis: 'Redis',
};

/** The API answered 429: it is up, but this client is over its rate limit. */
export class RateLimitedError extends Error {
  constructor() {
    super('Rate limited');
    this.name = 'RateLimitedError';
  }
}

/** Calls GET /health/ready. 503 still carries a valid body describing what is down. */
export async function fetchReadiness(baseUrl: string, signal?: AbortSignal): Promise<Readiness> {
  const res = await fetch(`${baseUrl}/health/ready`, { signal, cache: 'no-store' });
  if (res.status === 429) throw new RateLimitedError();
  if (res.status !== 200 && res.status !== 503) {
    throw new Error(`Unexpected status ${res.status}`);
  }
  return readinessSchema.parse(await res.json());
}

export function useReadiness(baseUrl: string = apiBaseUrl()) {
  return useQuery({
    queryKey: ['api-readiness', baseUrl],
    queryFn: ({ signal }) => fetchReadiness(baseUrl, signal),
    refetchInterval: READINESS_POLL_MS,
    retry: false,
  });
}

function downDependencies(readiness: Readiness): string[] {
  return Object.entries(readiness.checks)
    .filter(([, check]) => check.status === 'down')
    .map(([name]) => DEPENDENCY_LABELS[name as DependencyName]);
}

/** Compact API status for the header. */
export function ApiStatusBadge({ baseUrl }: { baseUrl?: string }) {
  const { data, isPending, isError, error } = useReadiness(baseUrl);

  let badge;
  if (isPending) {
    badge = (
      <Badge variant="secondary">
        <LoaderCircle className="animate-spin" aria-hidden />
        Checking API…
      </Badge>
    );
  } else if (error instanceof RateLimitedError) {
    badge = (
      <Badge variant="warning" title="Too many requests from this client; retrying shortly">
        <CircleAlert aria-hidden />
        Rate limited
      </Badge>
    );
  } else if (isError) {
    badge = (
      <Badge variant="destructive">
        <CircleX aria-hidden />
        API unreachable
      </Badge>
    );
  } else if (data.status === 'ready') {
    badge = (
      <Badge variant="success">
        <CircleCheck aria-hidden />
        API operational
      </Badge>
    );
  } else {
    badge = (
      <Badge variant="warning" title={`Down: ${downDependencies(data).join(', ')}`}>
        <CircleAlert aria-hidden />
        API degraded
      </Badge>
    );
  }

  return (
    <div role="status" aria-live="polite">
      {badge}
    </div>
  );
}

/** Per-dependency breakdown for the dashboard. */
export function ApiStatusDetails({ baseUrl }: { baseUrl?: string }) {
  const { data, isPending, isError, error } = useReadiness(baseUrl);

  if (isPending) return <p className="text-muted-foreground text-sm">Checking services…</p>;
  if (error instanceof RateLimitedError) {
    return (
      <p className="text-sm text-amber-700">
        The API is rate limiting this client. Status will refresh shortly.
      </p>
    );
  }
  if (isError) {
    return (
      <p className="text-destructive text-sm">
        Cannot reach the API at {baseUrl ?? apiBaseUrl()}. Is it running?
      </p>
    );
  }

  return (
    <ul className="divide-y text-sm">
      {Object.entries(data.checks).map(([name, check]) => (
        <li key={name} className="flex items-center justify-between py-2">
          <span>{DEPENDENCY_LABELS[name as DependencyName]}</span>
          {check.status === 'up' ? (
            <span className="text-emerald-700">Up · {check.latencyMs} ms</span>
          ) : (
            <span className="text-destructive">Down ({check.error ?? 'unavailable'})</span>
          )}
        </li>
      ))}
    </ul>
  );
}
