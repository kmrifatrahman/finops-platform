import { describe, expect, it } from 'vitest';
import { BILLING_FORMATS, buildLoadQuery, loadSliceSchema } from './ingest.js';

describe('buildLoadQuery', () => {
  it.each(BILLING_FORMATS)(
    '%s: tenant, connection, period and load come from bound parameters',
    (format) => {
      const query = buildLoadQuery(format);
      expect(query).toMatch(/^INSERT INTO focus_line_items \(tenant_id, connection_id,/);
      expect(query).toContain('{tenant_id:UUID} AS tenant_id');
      expect(query).toContain('{connection_id:UUID} AS connection_id');
      expect(query).toContain('{period:Date} AS billing_period_start');
      expect(query).toContain('{load_id:UUID} AS load_id');
      expect(query).toContain('{provider:String} AS provider_name');
      expect(query).toMatch(/FORMAT CSVWithNames$/);
    },
  );

  it('never reads tenant or connection from the file', () => {
    for (const format of BILLING_FORMATS) {
      const structure = /FROM input\('([^']*)'\)/.exec(buildLoadQuery(format))?.[1] ?? '';
      expect(structure).not.toMatch(/tenant|connection|load/i);
    }
  });
});

describe('loadSliceSchema', () => {
  const slice = {
    tenantId: 'a0000000-0000-4000-8000-00000000000a',
    connectionId: 'c0000000-0000-4000-8000-00000000000c',
    billingPeriodStart: '2026-11-01',
  };

  it('accepts the first day of a month', () => {
    expect(loadSliceSchema.parse(slice)).toEqual(slice);
  });

  it.each(['2026-11-15', '2026-13-01', 'November'])('rejects period %s', (billingPeriodStart) => {
    expect(() => loadSliceSchema.parse({ ...slice, billingPeriodStart })).toThrow();
  });

  it('rejects ids that are not UUIDs', () => {
    expect(() => loadSliceSchema.parse({ ...slice, tenantId: "x' OR 1=1" })).toThrow();
  });
});
