import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditLog,
  cloudConnections,
  connectionChecks,
  connectionPurges,
  createDb,
  createTenant,
  type Db,
  ingestionRuns,
  DEV_TENANTS,
  DEV_USERS,
  memberships,
  recommendations,
  resolveOidcUser,
  scanRuns,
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

describe('cloud connections', () => {
  const connection = (tenantId: string, createdBy: string, name: string) => ({
    tenantId,
    provider: 'aws' as const,
    name,
    config: { accountId: '111111111111' },
    externalId: 'ext-' + name,
    createdBy,
  });

  it('lets owners and admins create connections in their own tenant only', async () => {
    await withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
      tx.insert(cloudConnections).values(connection(ACME, alice, 'acme-prod')),
    );
    await withContext(db, { userId: bob, tenantId: GLOBEX }, (tx) =>
      tx.insert(cloudConnections).values(connection(GLOBEX, bob, 'globex-prod')),
    );
    // bob is not a member of Acme
    await expect(
      withContext(db, { userId: bob, tenantId: ACME }, (tx) =>
        tx.insert(cloudConnections).values(connection(ACME, bob, 'sneaky')),
      ),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
    // alice is only a Viewer in Globex
    await expect(
      withContext(db, { userId: alice, tenantId: GLOBEX }, (tx) =>
        tx.insert(cloudConnections).values(connection(GLOBEX, alice, 'viewer-attempt')),
      ),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
    // cannot claim to be someone else
    await expect(
      withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
        tx.insert(cloudConnections).values(connection(ACME, bob, 'spoofed-creator')),
      ),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
  });

  it('shows connections only inside the current tenant', async () => {
    const names = (userId: string, tenantId: string) =>
      withContext(db, { userId, tenantId }, (tx) =>
        tx.select({ name: cloudConnections.name }).from(cloudConnections),
      ).then((rows) => rows.map((r) => r.name).sort());
    expect(await names(alice, ACME)).toEqual(['acme-prod']);
    expect(await names(alice, GLOBEX)).toEqual(['globex-prod']); // viewer can read
    expect(await names(bob, ACME)).toEqual([]); // not a member
    expect(await names(bob, GLOBEX)).toEqual(['globex-prod']);
  });

  it('lets owners ask for a check but never write its result', async () => {
    interface Ctx {
      userId: string;
      tenantId: string;
    }
    const own: Ctx = { userId: alice, tenantId: ACME };
    const id = async (ctx: Ctx) =>
      (await withContext(db, ctx, (tx) => tx.select().from(cloudConnections)))[0]?.id ?? '';
    const connectionId = await id(own);
    const ask = (ctx: Ctx, values: Partial<typeof connectionChecks.$inferInsert> = {}) =>
      withContext(db, ctx, (tx) =>
        tx
          .insert(connectionChecks)
          .values({ connectionId, tenantId: ctx.tenantId, requestedBy: ctx.userId, ...values }),
      );
    await expect(ask(own, { status: 'done' })).rejects.toMatchObject(pgError('42501', /security/));
    // Another tenant's connection, and a Viewer's own tenant
    await expect(ask({ userId: bob, tenantId: GLOBEX })).rejects.toMatchObject(
      pgError('42501', /security/),
    );
    const viewer = { userId: alice, tenantId: GLOBEX };
    await expect(ask(viewer, { connectionId: await id(viewer) })).rejects.toMatchObject(
      pgError('42501', /security/),
    );
    await ask(own);
    await expect(
      withContext(db, own, (tx) => tx.update(connectionChecks).set({ items: [] })),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
    const seen = (ctx: Ctx) => withContext(db, ctx, (tx) => tx.select().from(connectionChecks));
    expect(await seen(own)).toHaveLength(1);
    expect(await seen({ userId: bob, tenantId: GLOBEX })).toHaveLength(0);
  });

  it('stops viewers from changing or deleting connections', async () => {
    const result = await withContext(db, { userId: alice, tenantId: GLOBEX }, async (tx) => {
      const updated = await tx
        .update(cloudConnections)
        .set({ name: 'renamed' })
        .where(eq(cloudConnections.name, 'globex-prod'))
        .returning();
      const deleted = await tx
        .delete(cloudConnections)
        .where(eq(cloudConnections.name, 'globex-prod'))
        .returning();
      return { updated: updated.length, deleted: deleted.length };
    });
    expect(result).toEqual({ updated: 0, deleted: 0 });
  });

  it('keeps tenant, provider and external id immutable, even for owners', async () => {
    for (const change of [
      { tenantId: GLOBEX },
      { provider: 'gcp' as const },
      { externalId: 'swapped' },
    ]) {
      await expect(
        withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
          tx.update(cloudConnections).set(change).where(eq(cloudConnections.name, 'acme-prod')),
        ),
      ).rejects.toMatchObject(pgError('42501', /permission denied/));
    }
    const renamed = await withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
      tx
        .update(cloudConnections)
        .set({ name: 'acme-production' })
        .where(eq(cloudConnections.name, 'acme-prod'))
        .returning({ name: cloudConnections.name }),
    );
    expect(renamed).toEqual([{ name: 'acme-production' }]);
  });
});

describe('ingestion runs and the worker role', () => {
  let adminPool: pg.Pool;
  let workerPool: pg.Pool;
  let worker: Db;
  let acmeConn: string;
  let globexConn: string;

  beforeAll(async () => {
    adminPool = new pg.Pool({ connectionString: database.adminUrl, max: 1 });
    workerPool = new pg.Pool({ connectionString: database.workerUrl, max: 1 });
    worker = createDb(workerPool);
    const ids = await createDb(adminPool)
      .select({ id: cloudConnections.id, tenantId: cloudConnections.tenantId })
      .from(cloudConnections);
    acmeConn = ids.find((r) => r.tenantId === ACME)?.id ?? '';
    globexConn = ids.find((r) => r.tenantId === GLOBEX)?.id ?? '';
    expect(acmeConn && globexConn).toBeTruthy();
  });

  afterAll(async () => {
    await Promise.all([adminPool.end(), workerPool.end()]);
  });

  const manual = (tenantId: string, connectionId: string, requestedBy: string) => ({
    tenantId,
    connectionId,
    trigger: 'manual' as const,
    requestedBy,
  });

  it('lets owners and admins request a manual run for their own connections only', async () => {
    await withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
      tx.insert(ingestionRuns).values(manual(ACME, acmeConn, alice)),
    );
    const denied = [
      // viewer
      withContext(db, { userId: alice, tenantId: GLOBEX }, (tx) =>
        tx.insert(ingestionRuns).values(manual(GLOBEX, globexConn, alice)),
      ),
      // another tenant's connection under my tenant
      withContext(db, { userId: bob, tenantId: GLOBEX }, (tx) =>
        tx.insert(ingestionRuns).values(manual(GLOBEX, acmeConn, bob)),
      ),
      // the app may not pretend to be the scheduler or mark runs finished
      withContext(db, { userId: bob, tenantId: GLOBEX }, (tx) =>
        tx
          .insert(ingestionRuns)
          .values({ ...manual(GLOBEX, globexConn, bob), trigger: 'schedule' }),
      ),
      withContext(db, { userId: bob, tenantId: GLOBEX }, (tx) =>
        tx
          .insert(ingestionRuns)
          .values({ ...manual(GLOBEX, globexConn, bob), status: 'succeeded' }),
      ),
    ];
    for (const attempt of denied) {
      await expect(attempt).rejects.toMatchObject(pgError('42501', /row-level security/));
    }
  });

  it('allows only one queued or running run per connection', async () => {
    await expect(
      withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
        tx.insert(ingestionRuns).values(manual(ACME, acmeConn, alice)),
      ),
    ).rejects.toMatchObject(pgError('23505'));
  });

  it('shows runs only inside the current tenant, and the app cannot change them', async () => {
    const visible = (userId: string, tenantId: string) =>
      withContext(db, { userId, tenantId }, (tx) =>
        tx.select({ id: ingestionRuns.id }).from(ingestionRuns),
      );
    expect(await visible(alice, ACME)).toHaveLength(1);
    expect(await visible(bob, ACME)).toHaveLength(0);
    expect(await visible(bob, GLOBEX)).toHaveLength(0);
    await expect(
      withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
        tx.update(ingestionRuns).set({ status: 'succeeded' }),
      ),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
  });

  it("the worker reads every tenant's connections and records progress", async () => {
    const connections = await worker.select({ id: cloudConnections.id }).from(cloudConnections);
    expect(connections.map((c) => c.id).sort()).toEqual([acmeConn, globexConn].sort());

    await worker.insert(ingestionRuns).values({
      tenantId: GLOBEX,
      connectionId: globexConn,
      trigger: 'schedule',
    });
    const updated = await worker
      .update(ingestionRuns)
      .set({ status: 'succeeded', source: 'sample', rowsLoaded: 42, periods: ['2026-11-01'] })
      .where(eq(ingestionRuns.connectionId, globexConn))
      .returning({ rows: ingestionRuns.rowsLoaded });
    expect(updated).toEqual([{ rows: 42 }]);
    await worker
      .update(cloudConnections)
      .set({ lastSyncAt: new Date(), status: 'healthy' })
      .where(eq(cloudConnections.id, globexConn));
  });

  it('the worker cannot change connection settings, fake manual runs or read people', async () => {
    await expect(
      worker.update(cloudConnections).set({ config: {} }).where(eq(cloudConnections.id, acmeConn)),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
    await expect(
      worker.insert(ingestionRuns).values(manual(ACME, acmeConn, alice)),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
    await expect(
      worker.insert(ingestionRuns).values({
        tenantId: GLOBEX,
        connectionId: acmeConn,
        trigger: 'schedule',
      }),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
    for (const table of [users, tenants, memberships, auditLog]) {
      await expect(worker.select().from(table)).rejects.toMatchObject(
        pgError('42501', /permission denied/),
      );
    }
  });

  it('scans and recommendations: people decide, scans write, tenants stay apart', async () => {
    const as = { userId: bob, tenantId: GLOBEX }; // Admin of Globex; alice only views it
    const viewer = { userId: alice, tenantId: GLOBEX };
    const scan = { tenantId: GLOBEX, connectionId: globexConn, trigger: 'manual' as const };
    await expect(
      withContext(db, viewer, (tx) => tx.insert(scanRuns).values({ ...scan, requestedBy: alice })),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
    await expect(
      withContext(db, as, (tx) =>
        tx.insert(scanRuns).values({ ...scan, connectionId: acmeConn, requestedBy: bob }),
      ),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
    await withContext(db, as, (tx) => tx.insert(scanRuns).values({ ...scan, requestedBy: bob }));

    const content = {
      tenantId: GLOBEX,
      connectionId: globexConn,
      key: 'ebs-gp2',
      ruleId: 'ebs-gp2',
      pillar: 'performance' as const,
      severity: 'medium' as const,
      effort: 'low' as const,
      risk: 'low' as const,
      confidence: 'high' as const,
      title: 't',
      why: 'w',
      check: 'c',
      steps: ['s'],
      resourceCount: 0,
      resources: [],
    };
    await expect(
      withContext(db, as, (tx) => tx.insert(recommendations).values(content)),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
    await expect(
      worker.insert(recommendations).values({ ...content, connectionId: acmeConn }),
    ).rejects.toMatchObject(pgError('42501', /row-level security/));
    await worker.insert(recommendations).values(content);

    const seenBy = (ctx: { userId: string; tenantId: string }) =>
      withContext(db, ctx, (tx) => tx.select({ id: recommendations.id }).from(recommendations));
    expect(await seenBy(viewer)).toHaveLength(1);
    expect(await seenBy({ userId: alice, tenantId: ACME })).toHaveLength(0);
    expect(await seenBy({ userId: bob, tenantId: ACME })).toHaveLength(0);

    const decide = (
      ctx: { userId: string; tenantId: string },
      by: string,
      status: 'dismissed' | 'resolved',
    ) =>
      // prettier-ignore
      withContext(db, ctx, (tx) =>
        tx
          .update(recommendations)
          .set({ status, statusChangedBy: by })
          .returning({ id: recommendations.id }),
      );
    expect(await decide(viewer, alice, 'dismissed')).toEqual([]); // viewers change nothing
    expect(await decide({ userId: alice, tenantId: ACME }, alice, 'dismissed')).toEqual([]);
    expect(await decide(as, bob, 'dismissed')).toHaveLength(1);
    for (const attempt of [decide(as, alice, 'dismissed'), decide(as, bob, 'resolved')]) {
      await expect(attempt).rejects.toMatchObject(pgError('42501', /row-level security/));
    }
    await expect(
      withContext(db, as, (tx) => tx.update(recommendations).set({ title: 'x' })),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
  });

  it('records a deleted connection for purging; only the worker sees it, and only marks it done', async () => {
    await withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
      tx.delete(cloudConnections).where(eq(cloudConnections.id, acmeConn)),
    );
    const pending = await worker
      .select({ connectionId: connectionPurges.connectionId, tenantId: connectionPurges.tenantId })
      .from(connectionPurges);
    expect(pending).toEqual([{ connectionId: acmeConn, tenantId: ACME }]);

    // The API role has no access at all, even inside its own tenant.
    await expect(
      withContext(db, { userId: alice, tenantId: ACME }, (tx) =>
        tx.select().from(connectionPurges),
      ),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
    // The worker cannot invent purges, retarget them or remove the record.
    await expect(
      worker.insert(connectionPurges).values({ connectionId: globexConn, tenantId: GLOBEX }),
    ).rejects.toMatchObject(pgError('42501', /permission denied/));
    await expect(worker.update(connectionPurges).set({ tenantId: GLOBEX })).rejects.toMatchObject(
      pgError('42501', /permission denied/),
    );
    await expect(worker.delete(connectionPurges)).rejects.toMatchObject(
      pgError('42501', /permission denied/),
    );
    const done = await worker
      .update(connectionPurges)
      .set({ purgedAt: new Date() })
      .where(eq(connectionPurges.connectionId, acmeConn))
      .returning({ id: connectionPurges.connectionId });
    expect(done).toEqual([{ id: acmeConn }]);
  });
});
