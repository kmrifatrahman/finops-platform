import { type Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ecbUrl, refreshFxRates } from './fx.js';

const BASE = 'https://data-api.ecb.europa.eu/service/data/EXR/D..EUR.SP00.A?format=csvdata';
const now = () => new Date('2026-12-15T10:00:00Z');

describe('ecbUrl', () => {
  it('backfills about 13 months on the first run', () => {
    expect(ecbUrl(BASE, null, now())).toBe(`${BASE}&startPeriod=2025-11-10`);
  });

  it('then re-reads the last week (late corrections)', () => {
    expect(ecbUrl(BASE, '2026-12-12', now())).toBe(`${BASE}&startPeriod=2026-12-05`);
  });
});

describe('refreshFxRates', () => {
  it('streams the CSV into the loader (never calls the real ECB in tests)', async () => {
    const load = vi.fn(async (csv: Readable) => {
      let text = '';
      for await (const chunk of csv) text += String(chunk);
      expect(text).toContain('USD');
    });
    const fetchStub = vi
      .fn()
      .mockResolvedValue(new Response('CURRENCY,TIME_PERIOD,OBS_VALUE\nUSD,2026-12-12,1.08\n'));
    await refreshFxRates(BASE, {
      latestRateDate: () => Promise.resolve('2026-12-12'),
      load,
      fetch: fetchStub,
      now,
    });
    expect(fetchStub).toHaveBeenCalledWith(`${BASE}&startPeriod=2026-12-05`, expect.anything());
    expect(load).toHaveBeenCalledOnce();
  });

  it('fails clearly on an HTTP error', async () => {
    await expect(
      refreshFxRates(BASE, {
        latestRateDate: () => Promise.resolve(null),
        load: vi.fn(),
        fetch: vi.fn().mockResolvedValue(new Response('busy', { status: 503 })),
        now,
      }),
    ).rejects.toThrow('ECB rates request failed with HTTP 503');
  });
});
