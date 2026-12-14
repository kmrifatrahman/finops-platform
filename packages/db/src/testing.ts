// Test helper (devDependency consumers only): a throwaway Postgres 17 with migrations and dev seed
// applied, plus a login-enabled finops_app role so tests run exactly as the API does.
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { runMigrations } from './scripts/migrate.js';
import { seedDevData } from './scripts/seed.js';

export const TEST_ISSUER = 'http://keycloak.test/realms/finops';
const APP_PASSWORD = 'app-test-password';

export interface TestDatabase {
  container: StartedPostgreSqlContainer;
  /** Owner connection (migrations, seed, bypasses RLS). */
  adminUrl: string;
  /** finops_app connection (RLS applies). */
  appUrl: string;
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

  const url = new URL(adminUrl);
  url.username = 'finops_app';
  url.password = APP_PASSWORD;
  return {
    container,
    adminUrl,
    appUrl: url.toString(),
    stop: async () => {
      await container.stop();
    },
  };
}
