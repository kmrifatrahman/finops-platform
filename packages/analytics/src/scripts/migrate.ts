import { createClient } from '@clickhouse/client';
import { loadEnv } from '@finops/config';
import { z } from 'zod';
import { runAnalyticsMigrations } from '../migrate.js';
import { ensureAnalyticsUsers } from '../users.js';

const env = loadEnv(
  z.object({
    CLICKHOUSE_URL: z.url(),
    CLICKHOUSE_DB: z.string().min(1),
    CLICKHOUSE_USER: z.string().min(1),
    CLICKHOUSE_PASSWORD: z.string().min(1),
    // Local dev and CI: create the reader/ingest users. Elsewhere infrastructure provisions them.
    CLICKHOUSE_READER_PASSWORD: z.string().min(1).optional(),
    CLICKHOUSE_INGEST_PASSWORD: z.string().min(1).optional(),
  }),
);
const ch = createClient({
  url: env.CLICKHOUSE_URL,
  database: env.CLICKHOUSE_DB,
  username: env.CLICKHOUSE_USER,
  password: env.CLICKHOUSE_PASSWORD,
});
try {
  const ran = await runAnalyticsMigrations(ch);
  process.stdout.write(
    `ClickHouse migrations applied: ${ran.length ? ran.join(', ') : 'none pending'}\n`,
  );
  if (env.CLICKHOUSE_READER_PASSWORD && env.CLICKHOUSE_INGEST_PASSWORD) {
    await ensureAnalyticsUsers(ch, {
      readerPassword: env.CLICKHOUSE_READER_PASSWORD,
      ingestPassword: env.CLICKHOUSE_INGEST_PASSWORD,
    });
    process.stdout.write('ClickHouse users finops_reader and finops_ingest are up to date.\n');
  }
} finally {
  await ch.close();
}
