// Test helper (devDependency consumers only): a throwaway Postgres 17 with migrations and dev seed
// applied, plus a login-enabled finops_app role so tests run exactly as the API does.
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { runMigrations } from './scripts/migrate.js';
import { enableWorkerLogin, seedDevData } from './scripts/seed.js';

export const TEST_ISSUER = 'http://keycloak.test/realms/finops';
const APP_PASSWORD = 'app-test-password';
const WORKER_PASSWORD = 'worker-test-password';

export interface TestDatabase {
  container: StartedPostgreSqlContainer;
  /** Owner connection (migrations, seed, bypasses RLS). */
  adminUrl: string;
  /** finops_app connection (RLS applies). */
  appUrl: string;
  /** finops_worker connection (cross-tenant ingestion role, column-limited). */
  workerUrl: string;
  stop: () => Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer('postgres:17.12-alpine')
    .withDatabase('finops')
    .withUsername('finops')
    .withPassword('owner-test-password')
    .start();
  const adminUrl = container.getConnectionUri();
  await runMigrations(adminUrl);

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`ALTER ROLE finops_app LOGIN PASSWORD '${APP_PASSWORD}'`);
  await admin.query('GRANT CONNECT ON DATABASE finops TO finops_app');
  await admin.end();
  await seedDevData(adminUrl, TEST_ISSUER);
  await enableWorkerLogin(adminUrl, WORKER_PASSWORD);

  const as = (username: string, password: string) => {
    const url = new URL(adminUrl);
    url.username = username;
    url.password = password;
    return url.toString();
  };
  return {
    container,
    adminUrl,
    appUrl: as('finops_app', APP_PASSWORD),
    workerUrl: as('finops_worker', WORKER_PASSWORD),
    stop: async () => {
      await container.stop();
    },
  };
}
