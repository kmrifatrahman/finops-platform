import { fileURLToPath } from 'node:url';
import { dbAdminEnvSchema, loadEnv } from '@finops/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { DEV_TENANTS, DEV_USERS } from '../dev-fixtures.js';
import { memberships, tenants, users } from '../schema.js';

/**
 * Local development data, idempotent. Runs as the owner (bypasses RLS).
 * alice: Owner of Acme, Viewer of Globex. bob: Admin of Globex.
 */
export async function seedDevData(connectionString: string, issuer: string): Promise<void> {
  const pool = new pg.Pool({ connectionString, max: 1 });
  const db = drizzle(pool);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(tenants).values([DEV_TENANTS.acme, DEV_TENANTS.globex]).onConflictDoNothing();
      const ids: Record<keyof typeof DEV_USERS, string> = { alice: '', bob: '' };
      for (const key of Object.keys(DEV_USERS) as (keyof typeof DEV_USERS)[]) {
        const u = DEV_USERS[key];
        const [row] = await tx
          .insert(users)
          .values({
            oidcIssuer: issuer,
            oidcSubject: u.subject,
            email: u.email,
            displayName: u.displayName,
          })
          .onConflictDoUpdate({
            target: [users.oidcIssuer, users.oidcSubject],
            set: { email: u.email, displayName: u.displayName },
          })
          .returning({ id: users.id });
        if (!row) throw new Error(`could not seed user ${key}`);
        ids[key] = row.id;
      }
      await tx
        .insert(memberships)
        .values([
          { tenantId: DEV_TENANTS.acme.id, userId: ids.alice, role: 'owner' },
          { tenantId: DEV_TENANTS.globex.id, userId: ids.alice, role: 'viewer' },
          { tenantId: DEV_TENANTS.globex.id, userId: ids.bob, role: 'admin' },
        ])
        .onConflictDoNothing();
    });
  } finally {
    await pool.end();
  }
}

/**
 * Lets the worker role log in with `password` (local dev and CI; infrastructure does this
 * elsewhere). ALTER ROLE takes no bound parameters, so Postgres quotes the value with format(%L).
 */
export async function enableWorkerLogin(connectionString: string, password: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const { rows } = await client.query<{ alter: string; grant: string }>(
      `select format('ALTER ROLE finops_worker LOGIN PASSWORD %L', $1::text) as alter,
              format('GRANT CONNECT ON DATABASE %I TO finops_worker', current_database()) as grant`,
      [password],
    );
    const [statements] = rows;
    if (!statements) throw new Error('could not prepare worker role statements');
    await client.query(statements.alter);
    await client.query(statements.grant);
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = loadEnv(dbAdminEnvSchema);
  await seedDevData(env.DATABASE_URL, env.OIDC_ISSUER_URL);
  process.stdout.write('Seeded tenants Acme and Globex with alice and bob.\n');
  if (env.POSTGRES_WORKER_PASSWORD) {
    await enableWorkerLogin(env.DATABASE_URL, env.POSTGRES_WORKER_PASSWORD);
    process.stdout.write('Worker role finops_worker can log in.\n');
  }
}
