import { type ClickHouseClient } from '@clickhouse/client';

/** Fixed user names, like finops_app in Postgres. Passwords come from the environment. */
export const READER_USER = 'finops_reader';
export const INGEST_USER = 'finops_ingest';

const ROLES = { [READER_USER]: 'finops_reader_role', [INGEST_USER]: 'finops_ingest_role' } as const;

// DDL cannot take bound parameters, so the password is checked against a strict alphabet
// (generated secrets are base64url) before it is quoted into the statement.
const PASSWORD = /^[A-Za-z0-9_-]{16,128}$/;

export interface AnalyticsUserPasswords {
  readerPassword: string;
  ingestPassword: string;
}

/**
 * Creates or updates the reader and ingest users and their roles (local dev and CI; infrastructure
 * provisions them elsewhere). Run after migrations, as an admin user. Idempotent.
 */
export async function ensureAnalyticsUsers(
  ch: ClickHouseClient,
  passwords: AnalyticsUserPasswords,
): Promise<void> {
  const users: [keyof typeof ROLES, string][] = [
    [READER_USER, passwords.readerPassword],
    [INGEST_USER, passwords.ingestPassword],
  ];
  for (const [user, password] of users) {
    if (!PASSWORD.test(password)) {
      throw new Error(`${user} password must be 16-128 characters of A-Z a-z 0-9 _ -`);
    }
    const role = ROLES[user];
    // readonly = 2: queries cannot write, but may set per-query settings such as SQL_tenant_id.
    const settings = user === READER_USER ? ' SETTINGS readonly = 2' : '';
    const statements = [
      `CREATE USER IF NOT EXISTS ${user} IDENTIFIED WITH sha256_password BY '${password}'`,
      `ALTER USER ${user} IDENTIFIED WITH sha256_password BY '${password}'${settings}`,
      `GRANT ${role} TO ${user}`,
      `ALTER USER ${user} DEFAULT ROLE ${role}`,
    ];
    for (const query of statements) await ch.command({ query });
  }
}
