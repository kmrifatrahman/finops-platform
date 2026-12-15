import { Readable } from 'node:stream';

export interface FxDeps {
  /** Latest rate date already stored (YYYY-MM-DD), or null when the table is empty. */
  latestRateDate(): Promise<string | null>;
  load(csv: Readable): Promise<void>;
  fetch?: typeof fetch;
  now?: () => Date;
}

const DAY = 86_400_000;

/** ECB data API URL with a start date: 400 days back on first run (13 months), else a week back. */
export function ecbUrl(baseUrl: string, latest: string | null, now: Date): string {
  const start = latest
    ? new Date(Date.parse(latest) - 7 * DAY)
    : new Date(now.getTime() - 400 * DAY);
  const url = new URL(baseUrl);
  url.searchParams.set('startPeriod', start.toISOString().slice(0, 10));
  return url.toString();
}

/** Downloads ECB reference rates (public data, no credentials) and loads them into ClickHouse. */
export async function refreshFxRates(baseUrl: string, deps: FxDeps): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const url = ecbUrl(baseUrl, await deps.latestRateDate(), now);
  const response = await (deps.fetch ?? fetch)(url, {
    headers: { accept: 'text/csv' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`ECB rates request failed with HTTP ${response.status}`);
  }
  await deps.load(Readable.fromWeb(response.body));
}
