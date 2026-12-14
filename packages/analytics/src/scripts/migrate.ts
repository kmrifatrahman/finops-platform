import { createClient } from '@clickhouse/client';
import { loadEnv } from '@finops/config';
import { z } from 'zod';
import { runAnalyticsMigrations } from '../migrate.js';

const env = loadEnv(
  z.object({
    CLICKHOUSE_URL: z.url(),
    CLICKHOUSE_DB: z.string().min(1),
    CLICKHOUSE_USER: z.string().min(1),
    CLICKHOUSE_PASSWORD: z.string().min(1),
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
} finally {
  await ch.close();
}
