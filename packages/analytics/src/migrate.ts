import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ClickHouseClient } from '@clickhouse/client';

export const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Applies pending *.sql migrations in name order, once each (recorded in schema_migrations). */
export async function runAnalyticsMigrations(
  ch: ClickHouseClient,
  folder: string = MIGRATIONS_FOLDER,
): Promise<string[]> {
  await ch.command({
    query: `CREATE TABLE IF NOT EXISTS schema_migrations
            (name String, applied_at DateTime64(3) DEFAULT now64(3))
            ENGINE = MergeTree ORDER BY name`,
  });
  const appliedRows = await ch
    .query({ query: 'SELECT name FROM schema_migrations', format: 'JSONEachRow' })
    .then((r) => r.json<{ name: string }>());
  const applied = new Set(appliedRows.map((r) => r.name));

  const files = (await readdir(folder)).filter((f) => f.endsWith('.sql')).sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(folder, file), 'utf8');
    for (const statement of splitStatements(sql)) await ch.command({ query: statement });
    await ch.insert({
      table: 'schema_migrations',
      values: [{ name: file }],
      format: 'JSONEachRow',
    });
    ran.push(file);
  }
  return ran;
}

/** Splits on semicolons at line ends; strips `--` comment lines. Migrations must not use `;` in strings. */
export function splitStatements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}
