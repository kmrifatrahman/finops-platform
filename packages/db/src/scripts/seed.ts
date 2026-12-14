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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = loadEnv(dbAdminEnvSchema);
  await seedDevData(env.DATABASE_URL, env.OIDC_ISSUER_URL);
  process.stdout.write('Seeded tenants Acme and Globex with alice and bob.\n');
}
