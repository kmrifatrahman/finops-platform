import {
  cloudConnections,
  connectionChecks,
  createDb,
  type Db,
  DEV_TENANTS,
  ingestionRuns,
  scanRuns,
} from '@finops/db';
import { startTestDatabase, type TestDatabase } from '@finops/db/testing';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCheckRepository } from '../src/checking/repository.js';
import { createIngestionRepository } from '../src/ingestion/repository.js';
import { createScanRepository } from '../src/scanning/repository.js';

const tenantId = DEV_TENANTS.acme.id;
const DAY = 86_400_000;
const now = Date.now();
let database: TestDatabase;
let adminPool: pg.Pool;
let workerPool: pg.Pool;
let admin: Db;
let worker: Db;
let repo: ReturnType<typeof createCheckRepository>;

beforeAll(async () => {
  database = await startTestDatabase();
  adminPool = new pg.Pool({ connectionString: database.adminUrl, max: 1 });
  workerPool = new pg.Pool({ connectionString: database.workerUrl, max: 2 });
  admin = createDb(adminPool);
  worker = createDb(workerPool); // the worker's own limited role
  repo = createCheckRepository(worker);
});
afterAll(async () => {
  await Promise.all([adminPool.end(), workerPool.end()]);
  await database.stop();
});

async function connect(accountId: string, createdAt = new Date(now - 3_600_000)) {
  const [row] = await admin
    .insert(cloudConnections)
    .values({ tenantId, provider: 'aws', name: accountId, config: { accountId }, createdAt })
    .returning({ id: cloudConnections.id });
  return row?.id ?? '';
}
const plan = () => repo.requestAutomaticChecks(new Date(now - 7 * DAY), new Date(now - 120_000));

describe('connection checks in the database', () => {
  it('looks by itself at new connections only, until they work', async () => {
    const id = await connect('1');
    await connect('2', new Date(now - 8 * DAY)); // given up on
    await connect('3', new Date(now)); // just added
    expect(await plan()).toEqual([id]);
    expect(await plan()).toEqual([]); // still queued
    expect(await repo.unfinishedChecks(new Date(now + DAY))).toEqual([id]);

    // Not scheduled for syncs or scans before a check worked.
    const syncs = () => createIngestionRepository(worker).activeConnections();
    const scans = () => createScanRepository(worker).createDueRuns(new Date(now - DAY));
    expect(await syncs()).toEqual([]);
    expect(await scans()).toEqual([]);

    await repo.markRunning(id, 'cloud');
    await repo.finish(id, { items: [], error: null, connection: null }, new Date());
    expect(await plan()).toEqual([id]); // not set up yet: look again

    const items = [{ id: 'access' as const, status: 'passed' as const, message: 'm', missing: [] }];
    const works = { status: 'healthy' as const, lastError: null };
    await repo.finish(id, { items, error: null, connection: works }, new Date());
    expect(await plan()).toEqual([]);
    expect(await repo.get(id)).toMatchObject({ status: 'healthy', checkStatus: 'done' });
    const [check] = await admin.select().from(connectionChecks);
    expect(check).toMatchObject({ source: 'cloud', items, requestedBy: null });
    expect(await syncs()).toEqual([{ id, tenantId }]);
    expect(await scans()).toHaveLength(1);
  });

  it('starts one scan and one sync, never two at a time', async () => {
    const connection = { id: await connect('4'), tenantId };
    expect(await repo.createScanRun(connection)).toBeTruthy();
    expect(await repo.createScanRun(connection)).toBeNull();
    expect(await repo.createSyncRun(connection)).toBeTruthy();
    expect(await repo.createSyncRun(connection)).toBeNull();
  });

  it('disappears with its connection', async () => {
    await admin.delete(cloudConnections);
    for (const table of [connectionChecks, scanRuns, ingestionRuns]) {
      expect(await admin.select().from(table).where(eq(table.tenantId, tenantId))).toEqual([]);
    }
  });
});
