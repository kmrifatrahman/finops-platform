import 'reflect-metadata';
import { createAccessTokenVerifier } from '@finops/auth';
import { apiEnvSchema } from '@finops/config';
import {
  ACCOUNT_ALREADY_CONNECTED,
  connectionCheckResultSchema,
  auditLogPageSchema,
  connectionListSchema,
  connectionSchema,
  costSummarySchema,
  ingestionRunListSchema,
  ingestionRunSchema,
  onboardingSchema,
  recommendationDetailSchema,
  recommendationListSchema,
  type SyncConnectionJob,
  currentTenantSchema,
  meSchema,
  membersSchema,
  tenantSchema,
} from '@finops/contracts';
import { createDb, DEV_TENANTS, DEV_USERS, recommendations, scanRuns } from '@finops/db';
import { startTestDatabase, TEST_ISSUER, type TestDatabase } from '@finops/db/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ThrottlerStorageService } from '@nestjs/throttler';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { ACCESS_TOKEN_VERIFIER, CLICKHOUSE, RATE_LIMIT_STORAGE } from '../src/infra/tokens.js';
import { SyncQueue } from '../src/modules/ingestion/sync-queue.js';
import { ScanQueue } from '../src/modules/recommendations/scan-queue.js';

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

const AUDIENCE = 'finops-api';
const ACME = DEV_TENANTS.acme.id;
const GLOBEX = DEV_TENANTS.globex.id;

let database: TestDatabase;
let app: NestFastifyApplication;
let signingKey: PrivateKey;
/** Stands in for BullMQ: records jobs, or fails like an unreachable Redis. */
const syncQueue = {
  jobs: [] as SyncConnectionJob[],
  down: false,
  enqueue: vi.fn((job: SyncConnectionJob) => {
    if (syncQueue.down) return Promise.reject(new Error('connect ECONNREFUSED'));
    syncQueue.jobs.push(job);
    return Promise.resolve();
  }),
};

const scanQueue = { enqueue: vi.fn().mockResolvedValue(undefined) };

/** Stands in for ClickHouse: answers with fixed rows and records what was asked. */
const clickhouse = {
  queries: [] as { query: string; params: string }[],
  query: vi.fn((q: { query: string; query_params?: unknown; clickhouse_settings?: unknown }) => {
    clickhouse.queries.push({
      query: q.query,
      params: JSON.stringify([q.query_params, q.clickhouse_settings]),
    });
    return Promise.resolve({
      json: () =>
        Promise.resolve([
          {
            billing_currency: 'USD',
            billing_period_start: '2026-12-01',
            charge_date: '2026-12-02',
            service_name: 'Amazon EC2',
            region_id: 'us-east-1',
            sub_account_id: '123456789012',
            billed_cost: '12.5',
            effective_cost: '12.5',
          },
        ]),
    });
  }),
  close: () => Promise.resolve(),
};

const tokenFor = (user: (typeof DEV_USERS)[keyof typeof DEV_USERS]) =>
  new SignJWT({ email: user.email, name: user.displayName })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setIssuer(TEST_ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(user.subject)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(signingKey);

async function call(
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  opts: { user?: (typeof DEV_USERS)[keyof typeof DEV_USERS]; tenant?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.user) headers.authorization = `Bearer ${await tokenFor(opts.user)}`;
  if (opts.tenant) headers['x-tenant-id'] = opts.tenant;
  return app.inject({
    method,
    url,
    headers,
    ...(opts.body === undefined ? {} : { payload: opts.body as Record<string, unknown> }),
  });
}

beforeAll(async () => {
  database = await startTestDatabase();
  const keys = await generateKeyPair('RS256');
  signingKey = keys.privateKey;
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'test', alg: 'RS256' };

  const env = apiEnvSchema.parse({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WEB_URL: 'http://localhost:3000',
    DATABASE_APP_URL: database.appUrl,
    CLICKHOUSE_URL: 'http://127.0.0.1:1',
    CLICKHOUSE_DB: 'finops',
    CLICKHOUSE_READER_PASSWORD: 'unused',
    REDIS_URL: 'redis://127.0.0.1:1',
    OIDC_ISSUER_URL: TEST_ISSUER,
    OIDC_API_AUDIENCE: AUDIENCE,
  });

  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(env)] })
    .overrideProvider(ACCESS_TOKEN_VERIFIER)
    .useValue(
      createAccessTokenVerifier({
        issuer: TEST_ISSUER,
        audience: AUDIENCE,
        getKey: createLocalJWKSet({ keys: [jwk] }),
      }),
    )
    .overrideProvider(RATE_LIMIT_STORAGE)
    .useValue(new ThrottlerStorageService())
    .overrideProvider(CLICKHOUSE)
    .useValue(clickhouse)
    .overrideProvider(SyncQueue)
    .useValue(syncQueue)
    .overrideProvider(ScanQueue)
    .useValue(scanQueue)
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), {
    logger: false,
  });
  await configureApp(app, env);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
  await database.stop();
});

describe('identity', () => {
  it('rejects missing and forged tokens', async () => {
    expect((await call('GET', '/me')).statusCode).toBe(401);
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer(TEST_ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(DEV_USERS.alice.subject)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign((await generateKeyPair('RS256')).privateKey);
    const res = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: `Bearer ${forged}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns the caller and their tenants', async () => {
    const res = await call('GET', '/me', { user: DEV_USERS.alice });
    expect(res.statusCode).toBe(200);
    const me = meSchema.parse(res.json());
    expect(me.user.email).toBe('alice@acme.test');
    expect(me.memberships.map((m) => [m.tenantSlug, m.role])).toEqual([
      ['acme', 'owner'],
      ['globex', 'viewer'],
    ]);
  });
});

describe('tenant isolation over HTTP', () => {
  it('serves a tenant to its members', async () => {
    const res = await call('GET', '/tenants/current', { user: DEV_USERS.alice, tenant: ACME });
    expect(res.statusCode).toBe(200);
    expect(currentTenantSchema.parse(res.json())).toMatchObject({
      tenant: { slug: 'acme' },
      role: 'owner',
    });
  });

  it('refuses a tenant the caller does not belong to', async () => {
    const res = await call('GET', '/tenants/current', { user: DEV_USERS.bob, tenant: ACME });
    expect(res.statusCode).toBe(403);
    const members = await call('GET', '/tenants/current/members', {
      user: DEV_USERS.bob,
      tenant: ACME,
    });
    expect(members.statusCode).toBe(403);
  });

  it('requires a valid tenant header', async () => {
    expect((await call('GET', '/tenants/current', { user: DEV_USERS.alice })).statusCode).toBe(400);
    expect(
      (await call('GET', '/tenants/current', { user: DEV_USERS.alice, tenant: 'acme' })).statusCode,
    ).toBe(400);
  });

  it('lists members of the current tenant only', async () => {
    const res = await call('GET', '/tenants/current/members', {
      user: DEV_USERS.alice,
      tenant: GLOBEX,
    });
    expect(res.statusCode).toBe(200);
    const { members } = membersSchema.parse(res.json());
    expect(members.map((m) => [m.email, m.role]).sort()).toEqual([
      ['alice@acme.test', 'viewer'],
      ['bob@globex.test', 'admin'],
    ]);
  });
});

describe('permissions and audit', () => {
  it('lets admins read the audit log and refuses viewers', async () => {
    const asViewer = await call('GET', '/audit-log', { user: DEV_USERS.alice, tenant: GLOBEX });
    expect(asViewer.statusCode).toBe(403);

    const asAdmin = await call('GET', '/audit-log', { user: DEV_USERS.bob, tenant: GLOBEX });
    expect(asAdmin.statusCode).toBe(200);
    const page = auditLogPageSchema.parse(asAdmin.json());
    // alice's refused attempt was recorded inside Globex, where she is a member.
    expect(page.events).toContainEqual(
      expect.objectContaining({ action: 'access.denied', outcome: 'denied' }),
    );
  });

  it('creates a tenant with the caller as owner and audits it atomically', async () => {
    const created = await call('POST', '/tenants', {
      user: DEV_USERS.bob,
      body: { name: 'Initech Holdings' },
    });
    expect(created.statusCode).toBe(201);
    const tenant = tenantSchema.parse(created.json());
    expect(tenant.slug).toBe('initech-holdings');

    const again = await call('POST', '/tenants', {
      user: DEV_USERS.bob,
      body: { name: 'Initech Holdings' },
    });
    expect(tenantSchema.parse(again.json()).slug).toMatch(/^initech-holdings-[0-9a-f]{6}$/);

    const log = auditLogPageSchema.parse(
      (await call('GET', '/audit-log', { user: DEV_USERS.bob, tenant: tenant.id })).json(),
    );
    expect(log.events.map((e) => e.action)).toContain('tenant.create');
    // Nobody else can see the new tenant.
    const outsider = await call('GET', '/tenants/current', {
      user: DEV_USERS.alice,
      tenant: tenant.id,
    });
    expect(outsider.statusCode).toBe(403);
  });

  it('validates request bodies', async () => {
    const res = await call('POST', '/tenants', { user: DEV_USERS.bob, body: { name: 'x' } });
    expect(res.statusCode).toBe(400);
  });

  it('paginates the audit log with a cursor', async () => {
    const first = auditLogPageSchema.parse(
      (await call('GET', '/audit-log?limit=1', { user: DEV_USERS.bob, tenant: GLOBEX })).json(),
    );
    expect(first.events).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = auditLogPageSchema.parse(
      (
        await call('GET', `/audit-log?limit=1&cursor=${first.nextCursor ?? ''}`, {
          user: DEV_USERS.bob,
          tenant: GLOBEX,
        })
      ).json(),
    );
    expect(second.events[0]?.id).not.toBe(first.events[0]?.id);
  });
});

describe('costs', () => {
  it('serves the summary of the current tenant only, also while Redis is down', async () => {
    clickhouse.queries = [];
    const res = await call('GET', '/costs/summary', { user: DEV_USERS.alice, tenant: ACME });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { currencies } = costSummarySchema.parse(res.json());
    expect(currencies[0]?.breakdowns.service).toEqual([
      { name: 'Amazon EC2', current: '12.5', previous: '0' },
    ]);
    expect(clickhouse.queries).toHaveLength(5);
    for (const { params } of clickhouse.queries) {
      expect(params).toContain(ACME);
      expect(params).not.toContain(GLOBEX);
    }
  });

  it('refuses outsiders without asking ClickHouse', async () => {
    clickhouse.queries = [];
    expect((await call('GET', '/costs/summary')).statusCode).toBe(401);
    const res = await call('GET', '/costs/summary', { user: DEV_USERS.bob, tenant: ACME });
    expect(res.statusCode).toBe(403);
    expect(clickhouse.queries).toEqual([]);
  });
});

describe('cloud connections', () => {
  const awsInput = (name: string, accountId = '123456789012') => ({
    provider: 'aws',
    name,
    config: { accountId, exportBucket: 'acme-cost-exports' },
  });

  it('lets an owner add a connection and see its read-only onboarding', async () => {
    const created = await call('POST', '/connections', {
      user: DEV_USERS.alice,
      tenant: ACME,
      body: awsInput('AWS production'),
    });
    expect(created.statusCode).toBe(201);
    const connection = connectionSchema.parse(created.json());
    expect(connection.status).toBe('pending');
    expect(connection.externalId).toMatch(/^[0-9a-f]{48}$/);

    const onboarding = onboardingSchema.parse(
      (
        await call('GET', `/connections/${connection.id}/onboarding`, {
          user: DEV_USERS.alice,
          tenant: ACME,
        })
      ).json(),
    );
    expect(onboarding.warning).toMatch(/placeholders/); // no platform identity in tests
    expect(onboarding.artifacts[0]?.content).toContain(connection.externalId ?? 'missing');

    const duplicate = await call('POST', '/connections', {
      user: DEV_USERS.alice,
      tenant: ACME,
      body: awsInput('AWS production', '210987654321'),
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ message: expect.stringContaining('name') as string });

    // The same account under another name would count its costs twice; other tenants may add it.
    const sameAccount = await call('POST', '/connections', {
      user: DEV_USERS.alice,
      tenant: ACME,
      body: awsInput('Same account'),
    });
    expect(sameAccount.statusCode).toBe(409);
    expect(sameAccount.json()).toMatchObject({ message: ACCOUNT_ALREADY_CONNECTED });
    const elsewhere = await call('POST', '/connections', {
      user: DEV_USERS.bob,
      tenant: GLOBEX,
      body: awsInput('Same account'),
    });
    expect(elsewhere.statusCode).toBe(201);
  });

  it('queues a check for the worker, one at a time, for Owners and Admins only', async () => {
    const list = connectionListSchema.parse(
      (await call('GET', '/connections', { user: DEV_USERS.alice, tenant: ACME })).json(),
    );
    const url = `/connections/${list.connections[0]?.id ?? ''}/check`;
    const alice = { user: DEV_USERS.alice, tenant: ACME };
    expect((await call('GET', url, alice)).json()).toEqual({ check: null });
    // Without Redis the request is kept; the worker's planner queues it later.
    expect([202, 503]).toContain((await call('POST', url, alice)).statusCode);
    const { check } = connectionCheckResultSchema.parse((await call('GET', url, alice)).json());
    expect(check).toMatchObject({ status: 'queued', automatic: false, items: [] });
    expect((await call('POST', url, alice)).statusCode).toBe(409);
    // Another tenant neither sees nor starts it.
    const bob = { user: DEV_USERS.bob, tenant: GLOBEX };
    expect((await call('GET', url, bob)).statusCode).toBe(404);
    expect((await call('POST', url, bob)).statusCode).toBe(404);
    const globex = connectionListSchema.parse((await call('GET', '/connections', bob)).json());
    const asViewer = { user: DEV_USERS.alice, tenant: GLOBEX };
    const other = `/connections/${globex.connections[0]?.id ?? ''}/check`;
    expect((await call('POST', other, asViewer)).statusCode).toBe(403);
    expect((await call('GET', other, asViewer)).statusCode).toBe(200);
  });

  it('keeps connections inside their tenant', async () => {
    const acme = connectionListSchema.parse(
      (await call('GET', '/connections', { user: DEV_USERS.alice, tenant: ACME })).json(),
    );
    const id = acme.connections[0]?.id ?? '';
    expect(id).not.toBe('');
    // bob is not in Acme
    expect(
      (await call('GET', '/connections', { user: DEV_USERS.bob, tenant: ACME })).statusCode,
    ).toBe(403);
    // in his own tenant, Acme's connection id simply does not exist
    const cross = await call('GET', `/connections/${id}`, { user: DEV_USERS.bob, tenant: GLOBEX });
    expect(cross.statusCode).toBe(404);
    const crossDelete = await call('DELETE', `/connections/${id}`, {
      user: DEV_USERS.bob,
      tenant: GLOBEX,
    });
    expect(crossDelete.statusCode).toBe(404);
  });

  it('lets viewers read but not manage', async () => {
    const created = await call('POST', '/connections', {
      user: DEV_USERS.bob,
      tenant: GLOBEX,
      body: {
        provider: 'gcp',
        name: 'Globex GCP',
        config: {
          billingAccountId: '01ABCD-23EF45-6789AB',
          projectId: 'globex-billing',
          dataset: 'billing_export',
          table: 'gcp_billing_export_resource_v1_01ABCD_23EF45_6789AB',
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const { id } = connectionSchema.parse(created.json());

    const asViewer = { user: DEV_USERS.alice, tenant: GLOBEX };
    expect((await call('GET', '/connections', asViewer)).statusCode).toBe(200);
    expect(
      (await call('POST', '/connections', { ...asViewer, body: awsInput('nope') })).statusCode,
    ).toBe(403);
    expect((await call('DELETE', `/connections/${id}`, asViewer)).statusCode).toBe(403);

    const deleted = await call('DELETE', `/connections/${id}`, {
      user: DEV_USERS.bob,
      tenant: GLOBEX,
    });
    expect(deleted.statusCode).toBe(204);
    const log = auditLogPageSchema.parse(
      (await call('GET', '/audit-log', { user: DEV_USERS.bob, tenant: GLOBEX })).json(),
    );
    const actions = log.events.map((e) => e.action);
    expect(actions).toContain('connection.create');
    expect(actions).toContain('connection.delete');
  });

  it('rejects invalid configs and ids', async () => {
    const bad = await call('POST', '/connections', {
      user: DEV_USERS.alice,
      tenant: ACME,
      body: { provider: 'aws', name: 'bad', config: { accountId: '12', exportBucket: 'x;y' } },
    });
    expect(bad.statusCode).toBe(400);
    expect(
      (await call('GET', '/connections/not-a-uuid', { user: DEV_USERS.alice, tenant: ACME }))
        .statusCode,
    ).toBe(400);
  });
});

describe('connection syncs', () => {
  let acmeConnection: string;
  let globexConnection: string;

  beforeAll(async () => {
    const create = async (
      user: (typeof DEV_USERS)[keyof typeof DEV_USERS],
      tenant: string,
      name: string,
    ) => {
      const res = await call('POST', '/connections', {
        user,
        tenant,
        body: {
          provider: 'aws',
          name,
          config: { accountId: '222222222222', exportBucket: 'sync-test-exports' },
        },
      });
      expect(res.statusCode).toBe(201);
      return connectionSchema.parse(res.json()).id;
    };
    acmeConnection = await create(DEV_USERS.alice, ACME, 'Sync test Acme');
    globexConnection = await create(DEV_USERS.bob, GLOBEX, 'Sync test Globex');
  });

  it('queues a manual sync for the worker and shows it in the runs', async () => {
    const res = await call('POST', `/connections/${acmeConnection}/sync`, {
      user: DEV_USERS.alice,
      tenant: ACME,
    });
    expect(res.statusCode).toBe(202);
    const run = ingestionRunSchema.parse(res.json());
    expect(run).toMatchObject({
      status: 'queued',
      trigger: 'manual',
      connectionId: acmeConnection,
    });
    expect(syncQueue.jobs).toEqual([
      { runId: run.id, tenantId: ACME, connectionId: acmeConnection },
    ]);

    const runs = ingestionRunListSchema.parse(
      (
        await call('GET', `/connections/${acmeConnection}/runs`, {
          user: DEV_USERS.alice,
          tenant: ACME,
        })
      ).json(),
    );
    expect(runs.runs.map((r) => r.id)).toEqual([run.id]);
  });

  it('refuses a second sync while one is queued or running', async () => {
    const res = await call('POST', `/connections/${acmeConnection}/sync`, {
      user: DEV_USERS.alice,
      tenant: ACME,
    });
    expect(res.statusCode).toBe(409);
    expect(syncQueue.jobs).toHaveLength(1);
  });

  it('lets viewers see runs but not start syncs, and hides other tenants', async () => {
    // alice is a Viewer in Globex
    expect(
      (
        await call('POST', `/connections/${globexConnection}/sync`, {
          user: DEV_USERS.alice,
          tenant: GLOBEX,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await call('GET', `/connections/${globexConnection}/runs`, {
          user: DEV_USERS.alice,
          tenant: GLOBEX,
        })
      ).statusCode,
    ).toBe(200);
    // bob (Admin of Globex) cannot reach Acme's connection from his tenant
    for (const [method, path] of [
      ['POST', 'sync'],
      ['GET', 'runs'],
    ] as const) {
      const res = await call(method, `/connections/${acmeConnection}/${path}`, {
        user: DEV_USERS.bob,
        tenant: GLOBEX,
      });
      expect(res.statusCode).toBe(404);
    }
  });

  it('keeps the run queued and says so when the job queue is down', async () => {
    syncQueue.down = true;
    try {
      const res = await call('POST', `/connections/${globexConnection}/sync`, {
        user: DEV_USERS.bob,
        tenant: GLOBEX,
      });
      expect(res.statusCode).toBe(503);
      const runs = ingestionRunListSchema.parse(
        (
          await call('GET', `/connections/${globexConnection}/runs`, {
            user: DEV_USERS.bob,
            tenant: GLOBEX,
          })
        ).json(),
      );
      expect(runs.runs[0]?.status).toBe('queued'); // the worker's planner re-enqueues it
    } finally {
      syncQueue.down = false;
    }
  });

  it('records the request in the audit log', async () => {
    const page = auditLogPageSchema.parse(
      (await call('GET', '/audit-log', { user: DEV_USERS.alice, tenant: ACME })).json(),
    );
    expect(page.events.map((e) => e.action)).toContain('connection.sync');
  });
});

describe('recommendations', () => {
  const alice = { user: DEV_USERS.alice, tenant: ACME as string }; // Owner of Acme, Viewer of Globex
  const list = async (as = alice) =>
    recommendationListSchema.parse((await call('GET', '/recommendations', as)).json());
  let worker: pg.Pool;
  let connectionId: string;
  let id: string;

  beforeAll(async () => {
    worker = new pg.Pool({ connectionString: database.workerUrl, max: 1 });
    const created = await call('POST', '/connections', {
      ...alice,
      body: {
        provider: 'aws',
        name: 'to scan',
        config: { accountId: '333333333333', exportBucket: 'acme-cost-exports' },
      },
    });
    connectionId = connectionSchema.parse(created.json()).id;
  });
  afterAll(async () => {
    await worker.end();
  });

  it('an Owner queues one scan per AWS connection; a Viewer may not', async () => {
    const denied = await call('POST', '/recommendations/scan', { ...alice, tenant: GLOBEX });
    expect(denied.statusCode).toBe(403);
    const res = await call('POST', '/recommendations/scan', alice);
    expect(res.statusCode).toBe(202);
    const { scans, scannableConnections } = await list();
    expect(res.json()).toEqual({ queued: scannableConnections });
    expect(scanQueue.enqueue).toHaveBeenCalledTimes(scannableConnections);
    expect(scans.find((s) => s.connectionId === connectionId)).toMatchObject({
      connectionName: 'to scan',
      status: 'queued',
      trigger: 'manual',
    });
    expect((await call('POST', '/recommendations/scan', alice)).statusCode).toBe(409);
  });

  it('lists what a scan stored, most urgent first, and adds up the savings once', async () => {
    const db = createDb(worker);
    await db.update(scanRuns).set({ status: 'succeeded', source: 'cloud', finishedAt: new Date() });
    const row = (key: string, severity: 'critical' | 'low', saving: number | null) => ({
      tenantId: ACME,
      connectionId,
      key,
      ruleId: key,
      pillar: 'cost' as const,
      severity,
      effort: 'low' as const,
      risk: 'low' as const,
      confidence: 'high' as const,
      title: key,
      why: 'why',
      check: 'check',
      steps: ['step'],
      monthlySaving: saving === null ? null : saving.toFixed(2),
      currency: saving === null ? null : 'USD',
      resourceCount: 1,
      resources: [{ id: 'i-1', name: null, region: 'us-east-1', note: 'n', saving }],
    });
    await db
      .insert(recommendations)
      .values([row('smaller', 'low', 10), row('stop', 'low', 25), row('root', 'critical', null)]);
    const data = await list();
    expect(data.recommendations.map((r) => r.title)).toEqual(['root', 'stop', 'smaller']);
    expect(data.savings).toEqual([{ currency: 'USD', monthly: '25.00' }]);
    // Every row says which account, region and resources it is about, also for older scans.
    const identity = {
      account: { name: 'to scan', id: '333333333333' },
      regions: ['us-east-1'],
      topResources: [{ id: 'i-1', name: null, context: null }],
    };
    expect(data.recommendations[1]).toMatchObject(identity);
    const detail = await call(
      'GET',
      `/recommendations/${data.recommendations[1]?.id ?? ''}`,
      alice,
    );
    expect(recommendationDetailSchema.parse(detail.json())).toMatchObject(identity);
    id = data.recommendations[1]?.id ?? '';
    // Nothing of this is visible in another tenant.
    expect((await list({ ...alice, tenant: GLOBEX })).recommendations).toEqual([]);
    const other = { user: DEV_USERS.bob, tenant: GLOBEX };
    expect((await call('GET', `/recommendations/${id}`, other)).statusCode).toBe(404);
    const change = { ...other, body: { status: 'dismissed' } };
    expect((await call('POST', `/recommendations/${id}/status`, change)).statusCode).toBe(404);
  });

  it('records decisions, with who and when, and leaves "fixed" to scans', async () => {
    const set = (body: unknown) =>
      call('POST', `/recommendations/${id}/status`, { ...alice, body });
    expect((await set({ status: 'resolved' })).statusCode).toBe(400);
    expect((await set({ status: 'snoozed' })).statusCode).toBe(400); // for how long?
    const snoozed = recommendationDetailSchema.parse(
      (await set({ status: 'snoozed', snoozeDays: 30, note: 'after the release' })).json(),
    );
    expect(snoozed).toMatchObject({ status: 'snoozed', statusNote: 'after the release' });
    expect(Date.parse(snoozed.snoozedUntil ?? '')).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect((await list()).savings).toEqual([{ currency: 'USD', monthly: '10.00' }]);
    expect((await set({ status: 'open' })).json()).toMatchObject({ snoozedUntil: null });

    const { events } = auditLogPageSchema.parse((await call('GET', '/audit-log', alice)).json());
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining(['recommendation.status', 'recommendations.scan']),
    );
  });
});
