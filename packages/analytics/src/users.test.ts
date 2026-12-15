import { type ClickHouseClient } from '@clickhouse/client';
import { describe, expect, it, vi } from 'vitest';
import { ensureAnalyticsUsers } from './users.js';

const fakeClient = () => {
  const command = vi.fn().mockResolvedValue(undefined);
  return { ch: { command } as unknown as ClickHouseClient, command };
};

describe('ensureAnalyticsUsers', () => {
  it('creates both users with their roles; the reader is read-only', async () => {
    const { ch, command } = fakeClient();
    await ensureAnalyticsUsers(ch, {
      readerPassword: 'reader_password_1234',
      ingestPassword: 'ingest-password-1234',
    });
    const sql = command.mock.calls.map(([arg]) => (arg as { query: string }).query);
    expect(sql).toContain('GRANT finops_reader_role TO finops_reader');
    expect(sql).toContain('GRANT finops_ingest_role TO finops_ingest');
    expect(sql.find((q) => q.startsWith('ALTER USER finops_reader IDENTIFIED'))).toMatch(
      /SETTINGS readonly = 2$/,
    );
    expect(sql.find((q) => q.startsWith('ALTER USER finops_ingest IDENTIFIED'))).not.toMatch(
      /readonly/,
    );
  });

  it.each(['short', "has'quote-1234567890", 'has space 1234567890'])(
    'refuses unsafe password %j before running any statement',
    async (password) => {
      const { ch, command } = fakeClient();
      await expect(
        ensureAnalyticsUsers(ch, {
          readerPassword: password,
          ingestPassword: 'ingest-password-1234',
        }),
      ).rejects.toThrow(/finops_reader password/);
      expect(command).not.toHaveBeenCalled();
    },
  );
});
