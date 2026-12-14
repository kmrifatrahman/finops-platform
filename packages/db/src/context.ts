import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function createDb(pool: pg.Pool): Db {
  return drizzle(pool, { schema });
}

/** Who is acting, and in which tenant. Row-level security reads both from the transaction. */
export interface DbContext {
  userId: string | null;
  tenantId?: string | null;
}

/**
 * Runs `fn` in a transaction with app.user_id / app.tenant_id set (transaction-local, so pooled
 * connections never leak context). All tenant data access in the app goes through this.
 */
export function withContext<T>(db: Db, ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.user_id', ${ctx.userId ?? ''}, true), set_config('app.tenant_id', ${ctx.tenantId ?? ''}, true)`,
    );
    return fn(tx);
  });
}

export interface OidcIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  displayName: string | null;
}

/** Finds or creates the user for a verified token. Returns the user id. */
export async function resolveOidcUser(db: Db, identity: OidcIdentity): Promise<string> {
  const result = await db.execute<{ id: string }>(
    sql`select app.resolve_oidc_user(${identity.issuer}, ${identity.subject}, ${identity.email}, ${identity.displayName}) as id`,
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('resolve_oidc_user returned no id');
  return id;
}

/** Creates a tenant with the context user as Owner. Must run inside withContext. */
export async function createTenant(tx: Tx, name: string, slug: string): Promise<string> {
  const result = await tx.execute<{ id: string }>(
    sql`select app.create_tenant(${name}, ${slug}) as id`,
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('create_tenant returned no id');
  return id;
}
