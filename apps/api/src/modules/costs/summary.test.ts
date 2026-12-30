import { costSummarySchema } from '@finops/contracts';
import { describe, expect, it } from 'vitest';
import { buildSummary, summaryPeriods } from './summary.js';

const usd = (period: string, extra: Record<string, string>) => ({
  billing_currency: 'USD',
  billing_period_start: period,
  ...extra,
});
const none = { daily: [], service: [], region: [], account: [] };

describe('summaryPeriods', () => {
  it('goes back over a new year', () => {
    expect(summaryPeriods(new Date('2027-01-01T00:30:00Z'))).toEqual([
      '2026-10-01',
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
    ]);
  });
});

describe('buildSummary', () => {
  it('is empty without data', () => {
    expect(buildSummary({ months: [], ...none })).toEqual({ currencies: [] });
  });

  it('compares the newest month that has data with the month before it', () => {
    const summary = buildSummary({
      ...none,
      months: [
        usd('2026-12-01', { billed_cost: '20', effective_cost: '19' }),
        usd('2026-10-01', { billed_cost: '5', effective_cost: '5' }),
        usd('2026-11-01', { billed_cost: '10', effective_cost: '9' }),
      ],
      service: [
        usd('2026-10-01', { service_name: 'EC2', billed_cost: '99' }),
        usd('2026-11-01', { service_name: 'EC2', billed_cost: '8' }),
        usd('2026-12-01', { service_name: 'EC2', billed_cost: '9' }),
        usd('2026-12-01', { service_name: 'RDS', billed_cost: '11' }),
        usd('2026-12-01', { service_name: 'Free tier', billed_cost: '0' }),
      ],
    });
    expect(costSummarySchema.parse(summary)).toEqual(summary);
    const [costs] = summary.currencies;
    expect(costs?.months.map((m) => m.period)).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
    expect(costs?.breakdowns.service).toEqual([
      { name: 'RDS', current: '11', previous: '0' },
      { name: 'EC2', current: '9', previous: '8' },
    ]);
  });

  it('keeps currencies apart', () => {
    const summary = buildSummary({
      ...none,
      months: [
        usd('2026-12-01', { billed_cost: '20', effective_cost: '20' }),
        {
          ...usd('2026-12-01', { billed_cost: '7', effective_cost: '7' }),
          billing_currency: 'EUR',
        },
      ],
    });
    expect(summary.currencies.map((c) => [c.currency, c.months[0]?.billed])).toEqual([
      ['EUR', '7'],
      ['USD', '20'],
    ]);
  });

  it('counts a charge dated outside its month in the month that bills it', () => {
    const day = (period: string, charge_date: string, effective_cost: string) =>
      usd(period, { charge_date, effective_cost });
    const summary = buildSummary({
      ...none,
      months: [
        usd('2026-10-01', { billed_cost: '19', effective_cost: '19' }),
        usd('2026-11-01', { billed_cost: '5', effective_cost: '5' }),
      ],
      daily: [
        day('2026-11-01', '2026-11-12', '5'),
        day('2026-10-01', '2026-11-12', '16'), // a domain renewal on October's bill
        day('2026-10-01', '2026-10-01', '3'),
      ],
    });
    expect(summary.currencies[0]?.daily).toEqual([
      { date: '2026-10-01', effective: '19.0000000000' },
      { date: '2026-11-12', effective: '5.0000000000' },
    ]);
  });

  it('ranks a large discount with the large costs', () => {
    const row = (region_id: string, billed_cost: string) =>
      usd('2026-12-01', { region_id, billed_cost });
    const summary = buildSummary({
      ...none,
      months: [usd('2026-12-01', { billed_cost: '76', effective_cost: '76' })],
      region: [
        row('us-west-1', '1'),
        row('', '-25'),
        row('us-east-1', '100'),
        usd('2026-11-01', { region_id: 'us-west-1', billed_cost: '90' }),
      ],
    });
    expect(summary.currencies[0]?.breakdowns.region.map((r) => r.name)).toEqual([
      'us-east-1',
      '',
      'us-west-1',
    ]);
  });
});
