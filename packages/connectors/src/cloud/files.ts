import { BillingSourceError } from '../billing/types.js';

/** A safe raw-store file name from a cloud object key: its last segment, other characters replaced. */
export function safeFileName(key: string, used: Set<string>): string {
  const base = (key.split('/').pop() ?? 'file')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 180);
  let name = base || 'file';
  for (let i = 2; used.has(name); i++) name = `${String(i)}-${base}`;
  used.add(name);
  return name;
}

/** CSV exports only for now: gzip or plain. Parquet is refused with a message the customer can act on. */
export function compressionOf(key: string, where: string): 'gzip' | 'none' {
  const lower = key.toLowerCase();
  if (lower.endsWith('.csv.gz') || lower.endsWith('.gz')) return 'gzip';
  if (lower.endsWith('.csv')) return 'none';
  if (lower.endsWith('.parquet') || lower.endsWith('.snappy.parquet')) {
    throw new BillingSourceError(
      `The cost export in ${where} is in Parquet format. CloudOpt reads CSV (gzip) exports: change the export's file format to CSV with GZIP compression.`,
    );
  }
  throw new BillingSourceError(
    `The cost export in ${where} contains a file CloudOpt cannot read (${key.split('/').pop() ?? key}).`,
  );
}
