import { type Readable } from 'node:stream';
import { type CloudProvider } from '@finops/contracts';

/** File layouts the loader understands (see @finops/analytics ingest). */
export type BillingFileFormat = 'focus-csv' | 'aws-cur-csv' | 'gcp-csv';

/** What a billing source needs to know about a connection. Identifiers only, never credentials. */
export interface SourceConnection {
  id: string;
  tenantId: string;
  provider: CloudProvider;
  config: unknown;
  externalId: string | null;
}

export interface BillingFile {
  /** File name as delivered (used for the raw copy); letters, digits, - _ . only. */
  name: string;
  format: BillingFileFormat;
  /** How the bytes from `open()` are compressed. The raw copy keeps them exactly as delivered. */
  compression: 'none' | 'gzip';
  /** CSV with a header row (gzipped if `compression` says so). Each call opens a fresh stream. */
  open(): Promise<Readable>;
}

/** Largest billing file accepted, compressed and unzipped: guards against runaway or hostile files. */
export const MAX_BILLING_FILE_BYTES = 5 * 1024 ** 3;
export const MAX_UNZIPPED_BILLING_FILE_BYTES = 50 * 1024 ** 3;

/**
 * Where a connection's billing data comes from. Step 2 ships the sample source (generated data,
 * ADR-020); the real readers (AWS S3, Azure Blob, GCP BigQuery) implement the same interface.
 */
export interface BillingSource {
  readonly kind: 'sample' | 'cloud';
  /** The files for one billing month (first day, YYYY-MM-01) as the provider currently has them. */
  listFiles(connection: SourceConnection, billingPeriodStart: string): Promise<BillingFile[]>;
}

/**
 * A failure the customer can act on (missing permission, export not found, ...). `userMessage` is
 * shown in the app, so it must be plain language and never contain secrets or internal details;
 * every other error is shown as a generic "problem on our side" message (ADR-020).
 */
export class BillingSourceError extends Error {
  constructor(
    readonly userMessage: string,
    options?: { cause?: unknown },
  ) {
    super(userMessage, options);
    this.name = 'BillingSourceError';
  }
}
