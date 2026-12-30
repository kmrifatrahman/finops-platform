import { z } from 'zod';

/**
 * AWS Cost and Usage Reports, the older export many accounts already have ("legacy CUR"). Read as
 * they are, so an account can be connected without creating anything new in it. Layout:
 *   {prefix}/{report}/{YYYYMMDD-YYYYMMDD}/{report}-Manifest.json   → always the current version
 *   {prefix}/{report}/{YYYYMMDD-YYYYMMDD}/{assembly id}/...        → every delivered version
 */
export const curManifestSchema = z.object({
  bucket: z.string(),
  contentType: z.string(),
  reportKeys: z.array(z.string()).max(10_000),
});

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches the top-level manifest of one billing month; group 1 is the report name. */
export function curManifestKey(prefix: string, billingPeriodStart: string): RegExp {
  const [year = 0, month = 1] = billingPeriodStart.split('-').map(Number);
  const day = (y: number, m: number) =>
    new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10).replaceAll('-', '');
  const range = `${day(year, month)}-${day(year, month + 1)}`;
  return new RegExp(`^${escapeRegExp(prefix)}([^/]+)/${range}/\\1-Manifest\\.json$`);
}
