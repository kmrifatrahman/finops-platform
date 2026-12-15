import { type ClickHouseClient, createClient } from '@clickhouse/client';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { runAnalyticsMigrations } from '../src/migrate.js';
import { ensureAnalyticsUsers, INGEST_USER, READER_USER } from '../src/users.js';

export const CLICKHOUSE_IMAGE = 'clickhouse/clickhouse-server:26.8.64.6-alpine';

export interface TestClickHouse {
  container: StartedTestContainer;
  /** Admin (migrations, test setup). */
  admin: ClickHouseClient;
  /** The API's user: read-only, row policies per tenant. */
  reader: ClickHouseClient;
  /** The worker's user: loads and replaces data. */
  ingest: ClickHouseClient;
  close(): Promise<void>;
}

/** Starts ClickHouse, applies migrations and creates the reader and ingest users. */
export async function startClickHouse(): Promise<TestClickHouse> {
  const container = await new GenericContainer(CLICKHOUSE_IMAGE)
    .withEnvironment({
      CLICKHOUSE_DB: 'finops',
      CLICKHOUSE_USER: 'finops',
      CLICKHOUSE_PASSWORD: 'test-password',
      CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1',
    })
    .withExposedPorts(8123)
    .withWaitStrategy(Wait.forHttp('/ping', 8123).forStatusCode(200))
    .start();
  const url = `http://${container.getHost()}:${container.getMappedPort(8123)}`;
  const client = (username: string, password: string) =>
    createClient({ url, database: 'finops', username, password });

  const admin = client('finops', 'test-password');
  await runAnalyticsMigrations(admin);
  await ensureAnalyticsUsers(admin, {
    readerPassword: 'reader_password_1234',
    ingestPassword: 'ingest_password_1234',
  });
  const reader = client(READER_USER, 'reader_password_1234');
  const ingest = client(INGEST_USER, 'ingest_password_1234');
  return {
    container,
    admin,
    reader,
    ingest,
    async close() {
      await Promise.all([admin.close(), reader.close(), ingest.close()]);
      await container.stop();
    },
  };
}
