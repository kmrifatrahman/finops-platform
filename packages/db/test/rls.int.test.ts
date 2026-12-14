import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditLog,
  createDb,
  createTenant,
  type Db,
  DEV_TENANTS,
  DEV_USERS,
  memberships,
  resolveOidcUser,
  tenants,
  users,
  withContext,
} from '../src/index.js';
import { startTestDatabase, TEST_ISSUER, type TestDatabase } from '../src/testing.js';

let database: TestDatabase;
let appPool: pg.Pool;
let db: Db;
let alice: string;
let bob: string;
const ACME = DEV_TENANTS.acme.id;
const GLOBEX = DEV_TENANTS.globex.id;

const identity = (u: (typeof DEV_USERS)[keyof typeof DEV_USERS]) => ({
  issuer: TEST_ISSUER,
  subject: u.subject,
  email: u.email,
  displayName: u.displayName,
});

beforeAll(async () => {
  database = await startTestDatabase();
  appPool = new pg.Pool({ connectionString: database.appUrl, max: 1 });
  db = createDb(appPool);
  alice = await resolveOidcUser(db, identity(DEV_USERS.alice));
  bob = await resolveOidcUser(db, identity(DEV_USERS.bob));
});

afterAll(async () => {
  await appPool.end();
  await database.stop();
});

/** Drizzle wraps driver errors; match on the underlying Postgres error. */
const pgError = (code: string, message?: RegExp) => ({
  cause: expect.objectContaining({
    code,
    ...(message ? { message: expect.stringMatching(message) as unknown } : {}),
  }) as unknown,
});

const audit = (tenantId: string | null, actorUserId: string) => ({
  tenantId,
  actorType: 'user',
  actorUserId,
  action: 'test.event',
  outcome: 'success',
});

describe('row-level security (Postgres)', () => {
  it('returns nothing when no context is set', async () => {
    await withContext(db, { userId: null }, async (tx) => {
      expect(await tx.select().from(tenants)).toHaveLength(0);
      expect(await tx.select().from(memberships)).toHaveLength(0);
      expect(await tx.select().from(users)).toHaveLength(0);
    });
    // And outside any transaction on the bare pool.
    expect(await db.select().from(tenants)).toHaveLength(0);
  });

  it('lets a user see only the tenants they belong to', async () => {
    const bobTenants = await withContext(db, { userId: bob }, (tx) => tx.select().from(tenants));
    expect(bobTenants.map((t) => t.id)).toEqual([GLOBEX]);

    const aliceTenants = await withContext(db, { userId: alice }, (tx) =>
      tx.select().from(tenants),
    );
    expect(aliceTenants.map((t) => t.id).sort()).toEqual([ACME, GLOBEX].sort());
  });

  it('tenant A cannot read tenant B even when B is set as the current tenant', async () => {
    // bob is not a member of Acme; pointing the context at Acme must not reveal anything.
    await withContext(db, { userId: bob, tenantId: ACME }, async (tx) => {
      expect(await tx.select().from(tenants)).toEqual([expect.objectContaining({ id: GLOBEX })]);
      const visible = await tx.select().from(memberships);
      expect(visible.every((m) => m.userId === bob)).toBe(true);
      expect(visible.some((m) => m.tenantId === ACME)).toBe(false);
      expect((await tx.select().from(users)).map((u) => u.id)).toEqual([bob]);
    });
  });

  it('shows the members of the current tenant to its members', async () => {
    const members = await withContext(db, { userId: alice, tenantId: GLOBEX }, (tx) =>
      tx
        .select()
        .from(memberships)
        .where(sql`${memberships.tenantId} = ${GLOBEX}`),
    );
    expect(members.map((m) => m.userId).sort()).toEqual([alice, bob].sort());
  });

  it('does not leak context to the next use of a pooled connection', async () => {
    await withContext(db, { userId: alice, tenantId: ACME }, (tx) => tx.select().from(tenants));
    expect(await db.select().from(tenants)).toHaveLength(0);
  });
});

describe('audit log', () => {
  it('accepts events for a tenant you belong to and rejects other tenants', async () => {
    await withContext(db, { userId: bob, tenantId: GLOBEX }, (tx) =>
      tx.insert(auditLog).values(audit(GLOBEX, bob)),
    );
    await expect(
      withContext(db, { userId: bob, tenantId: ACME }, (tx) =>
        tx.insert(auditLog).values(audit(ACME, bob)),
      ),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
  });

  it('rejects user-level events written as someone else', async () => {
    await expect(
      withContext(db, { userId: bob }, (tx) => tx.insert(auditLog).values(audit(null, alice))),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
  });

  it('is readable by owners and admins only', async () => {
    const asAdmin = await withContext(db, { userId: bob, tenantId: GLOBEX }, (tx) =>
      tx.select().from(auditLog),
    );
    expect(asAdmin.length).toBeGreaterThan(0);
    expect(asAdmin.every((e) => e.tenantId === GLOBEX)).toBe(true);

    const asViewer = await withContext(db, { userId: alice, tenantId: GLOBEX }, (tx) =>
      tx.select().from(auditLog),
    );
    expect(asViewer).toHaveLength(0);
  });

  it('cannot be changed or deleted, even by the owner role', async () => {
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await expect(admin.query(`UPDATE audit_log SET action = 'tampered'`)).rejects.toThrow(
        /append-only/,
      );
      await expect(admin.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
      await expect(admin.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
    } finally {
      await admin.end();
    }
  });
});

describe('privileged operations', () => {
  it('denies direct writes to tenants and memberships for the app role', async () => {
    await expect(
      withContext(db, { userId: alice }, (tx) =>
        tx.insert(tenants).values({ name: 'Sneaky', slug: 'sneaky' }),
      ),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
    await expect(
      withContext(db, { userId: bob, tenantId: GLOBEX }, (tx) =>
        tx.insert(memberships).values({ tenantId: ACME, userId: bob, role: 'owner' }),
      ),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
  });

  it('creates a tenant with the caller as owner, and refuses without a user', async () => {
    const id = await withContext(db, { userId: bob }, (tx) =>
      createTenant(tx, 'Initech', 'initech'),
    );
    const mine = await withContext(db, { userId: bob, tenantId: id }, (tx) =>
      tx
        .select()
        .from(memberships)
        .where(sql`${memberships.tenantId} = ${id}`),
    );
    expect(mine).toEqual([expect.objectContaining({ userId: bob, role: 'owner' })]);

    await expect(
      withContext(db, { userId: null }, (tx) => createTenant(tx, 'Nobody', 'nobody')),
    ).rejects.toMatchObject(pgError('42501', /no user in context/));
  });

  it('resolves the same user for the same identity', async () => {
    expect(await resolveOidcUser(db, identity(DEV_USERS.alice))).toBe(alice);
  });
});
