import {
  cloudConnections,
  createDb,
  type Db,
  DEV_TENANTS,
  recommendations,
  scanRuns,
} from '@finops/db';
import { startTestDatabase, type TestDatabase } from '@finops/db/testing';
import { type Evaluation, type Finding } from '@finops/recommendations';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScanRepository } from '../src/scanning/repository.js';

const ACME = DEV_TENANTS.acme.id;
let database: TestDatabase;
let adminPool: pg.Pool;
let workerPool: pg.Pool;
let admin: Db;
let repo: ReturnType<typeof createScanRepository>;
let connectionId: string;

beforeAll(async () => {
  database = await startTestDatabase();
  adminPool = new pg.Pool({ connectionString: database.adminUrl, max: 1 });
  workerPool = new pg.Pool({ connectionString: database.workerUrl, max: 2 });
  admin = createDb(adminPool);
  repo = createScanRepository(createDb(workerPool)); // the worker's own limited role
  const [row] = await admin
    .insert(cloudConnections)
    .values({ tenantId: ACME, provider: 'aws', name: 'scan me', config: {}, externalId: 'x' })
    .returning({ id: cloudConnections.id });
  connectionId = row?.id ?? '';
});
afterAll(async () => {
  await Promise.all([adminPool.end(), workerPool.end()]);
  await database.stop();
});

const finding = (key: string, resources = ['r-1']): Finding => ({
  key,
  ruleId: key,
  pillar: 'cost',
  severity: 'medium',
  effort: 'low',
  risk: 'low',
  confidence: 'high',
  title: key,
  why: 'w',
  check: 'c',
  steps: ['s'],
  command: null,
  monthlySaving: 1.5,
  currency: 'USD',
  resourceCount: resources.length,
  resources: resources.map((id) => ({
    id,
    name: null,
    region: null,
    note: 'n',
    saving: 1.5,
    type: null,
    arn: null,
    context: null,
  })),
});
const summary = { resourcesScanned: 5, regionsScanned: 1, checksRun: 43, gaps: [] };

async function scan(findings: Finding[], incompleteRules: string[] = []) {
  const [run] = await admin
    .insert(scanRuns)
    .values({ tenantId: ACME, connectionId, trigger: 'manual' })
    .returning({ id: scanRuns.id });
  const found = await repo.getRun(run?.id ?? '');
  if (!run || !found) throw new Error('no run');
  await repo.markRunning(run.id, 'cloud');
  const result: Evaluation = { findings, checksRun: 43, incompleteRules };
  expect(await repo.complete(run.id, found.connection, result, summary, new Date())).toBe(true);
}
const statuses = async () =>
  Object.fromEntries((await admin.select().from(recommendations)).map((r) => [r.key, r.status]));
const decide = (key: string, status: 'dismissed' | 'implemented') =>
  admin
    .update(recommendations)
    .set({ status })
    .where(and(eq(recommendations.connectionId, connectionId), eq(recommendations.key, key)));

describe('storing scans', () => {
  it('keeps one row per finding, remembers decisions and confirms fixes', async () => {
    await scan([finding('a'), finding('b'), finding('c'), finding('d')]);
    expect(await statuses()).toEqual({ a: 'open', b: 'open', c: 'open', d: 'open' });
    const [run] = await admin.select().from(scanRuns);
    expect(run).toMatchObject({ status: 'succeeded', source: 'cloud', ...summary });

    await decide('a', 'dismissed');
    await decide('b', 'implemented');
    // b is still there, c is gone, and d could not be checked.
    await scan([finding('a'), finding('b')], ['d']);
    expect(await statuses()).toEqual({ a: 'dismissed', b: 'open', c: 'resolved', d: 'open' });

    await scan([finding('a', ['r-1', 'r-2']), finding('c')]);
    expect(await statuses()).toEqual({ a: 'open', b: 'resolved', c: 'open', d: 'resolved' });
  });

  it('plans one scan a day, and only for accounts that have been synced', async () => {
    const yesterday = new Date(Date.now() - 86_400_000);
    await admin.delete(scanRuns);
    expect(await repo.createDueRuns(yesterday)).toEqual([]);
    await admin
      .update(cloudConnections)
      .set({ lastSyncAt: new Date() })
      .where(eq(cloudConnections.id, connectionId));
    const [runId, ...more] = await repo.createDueRuns(yesterday);
    expect(more).toEqual([]);
    expect(await repo.createDueRuns(yesterday)).toEqual([]);
    expect(await repo.queuedRuns(new Date(Date.now() + 1000))).toEqual([runId]);
    expect(await repo.failRunIfActive(runId ?? '', 'x')).toBe(true);
    expect(await repo.failRunIfActive(runId ?? '', 'x')).toBe(false);
  });

  it('stores nothing for a connection deleted during the scan', async () => {
    const [run] = await admin
      .insert(scanRuns)
      .values({ tenantId: ACME, connectionId, trigger: 'manual' })
      .returning({ id: scanRuns.id });
    const found = await repo.getRun(run?.id ?? '');
    await admin.delete(cloudConnections).where(eq(cloudConnections.id, connectionId));
    if (!run || !found) throw new Error('no run');
    const result = { findings: [finding('z')], checksRun: 1, incompleteRules: [] };
    expect(await repo.complete(run.id, found.connection, result, summary, new Date())).toBe(false);
    expect(await statuses()).toEqual({});
  });
});
