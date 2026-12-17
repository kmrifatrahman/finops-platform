import { type Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { csvField } from './csv.js';
import { createSampleSource, sampleDays, seededRandom } from './sample.js';
import { type SourceConnection } from './types.js';

const read = async (stream: Readable) => {
  let text = '';
  for await (const chunk of stream) text += String(chunk);
  return text;
};

const conn = (provider: SourceConnection['provider'], config: unknown): SourceConnection => ({
  id: 'c0000000-0000-4000-8000-0000000000a1',
  tenantId: 'a0000000-0000-4000-8000-00000000000a',
  provider,
  config,
  externalId: null,
});
const AWS = conn('aws', { accountId: '123456789012', exportBucket: 'acme-billing' });
const AZURE = conn('azure', {
  directoryTenantId: '11111111-2222-4333-8444-555555555555',
  subscriptionId: '66666666-7777-4888-9999-000000000000',
  storageAccount: 'acmebilling',
  container: 'exports',
});
const GCP = conn('gcp', {
  billingAccountId: '01ABCD-234567-89EF01',
  projectId: 'acme-billing',
  dataset: 'billing',
  table: 'gcp_billing_export_resource_v1_01ABCD_234567_89EF01',
});

const now = () => new Date('2026-12-15T10:00:00Z');
const source = createSampleSource({ now });

async function file(connection: SourceConnection, period: string) {
  const [f] = await source.listFiles(connection, period);
  if (!f) throw new Error('no file');
  const lines = (await read(await f.open())).trimEnd().split('\n');
  return { ...f, header: lines[0]?.split(',') ?? [], rows: lines.slice(1) };
}

describe('sampleDays', () => {
  it('covers a whole past month', () => {
    const days = sampleDays('2026-11-01', now());
    expect(days[0]).toBe('2026-11-01');
    expect(days).toHaveLength(30);
  });

  it('stops at yesterday for the current month and is empty for a future month', () => {
    expect(sampleDays('2026-12-01', now()).at(-1)).toBe('2026-12-14');
    expect(sampleDays('2027-01-01', now())).toEqual([]);
  });
});

describe('sample billing source', () => {
  it('is deterministic: the same connection and month give the same file', async () => {
    const open = async () => {
      const [f] = await source.listFiles(AWS, '2026-11-01');
      if (!f) throw new Error('no file');
      return read(await f.open());
    };
    const a = await open();
    const b = await open();
    expect(a).toBe(b);
  });

  it('AWS: FOCUS columns, the connection account, USD, one line per resource per day', async () => {
    const f = await file(AWS, '2026-11-01');
    expect(f.format).toBe('focus-csv');
    expect(f.name).toBe('sample-aws-2026-11.csv');
    expect(f.header).toEqual(expect.arrayContaining(['BilledCost', 'ServiceName', 'Tags']));
    expect(f.rows).toHaveLength(30 * 9);
    expect(f.rows[0]).toMatch(/^123456789012,/);
    expect(f.rows.every((r) => r.includes(',USD,'))).toBe(true);
    expect(f.rows[0]).toContain('"{""team"":');
  });

  it('Azure: subscription as sub-account and EUR', async () => {
    const f = await file(AZURE, '2026-11-01');
    expect(f.rows[0]).toContain('66666666-7777-4888-9999-000000000000');
    expect(f.rows.every((r) => r.includes(',EUR,'))).toBe(true);
  });

  it('GCP: billing export layout with credits as negative amounts', async () => {
    const f = await file(GCP, '2026-12-01');
    expect(f.format).toBe('gcp-csv');
    expect(f.header[0]).toBe('billing_account_id');
    expect(f.rows).toHaveLength(14 * 6);
    expect(f.rows.some((r) => /,-\d+\.\d+,USD,/.test(r))).toBe(true);
  });

  it('rejects a connection whose config does not match its provider', async () => {
    await expect(source.listFiles(conn('aws', { foo: 'bar' }), '2026-11-01')).rejects.toThrow();
  });
});

describe('helpers', () => {
  it('quotes CSV fields only when needed', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
  });

  it('seededRandom repeats per seed and stays in [0, 1)', () => {
    const a = seededRandom('x');
    const b = seededRandom('x');
    const values = Array.from({ length: 100 }, () => a());
    expect(values).toEqual(Array.from({ length: 100 }, () => b()));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
  });
});
