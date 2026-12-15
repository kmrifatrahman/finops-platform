import { z } from 'zod';

/** BullMQ queue shared by the API (manual syncs) and the worker (ADR-020). */
export const INGESTION_QUEUE = 'ingestion';
export const SYNC_CONNECTION_JOB = 'sync-connection';
/** Attempts per sync job (first try + retries with exponential backoff). */
export const SYNC_JOB_ATTEMPTS = 3;
export const SYNC_JOB_BACKOFF_MS = 30_000;

/** Job payload. The run row (ingestion_runs) is created first; the job id is the run id. */
export const syncConnectionJobSchema = z.object({
  runId: z.uuid(),
  tenantId: z.uuid(),
  connectionId: z.uuid(),
});
export type SyncConnectionJob = z.infer<typeof syncConnectionJobSchema>;

export const ingestionStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type IngestionStatus = z.infer<typeof ingestionStatusSchema>;

export const ingestionRunSchema = z.object({
  id: z.uuid(),
  connectionId: z.uuid(),
  trigger: z.enum(['schedule', 'manual']),
  /** sample = generated development data; cloud = the customer's real billing export. */
  source: z.enum(['sample', 'cloud']).nullable(),
  status: ingestionStatusSchema,
  /** First day of each billing month loaded. */
  periods: z.array(z.iso.date()),
  rowsLoaded: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  error: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
  finishedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type IngestionRun = z.infer<typeof ingestionRunSchema>;

export const ingestionRunListSchema = z.object({ runs: z.array(ingestionRunSchema) });
export type IngestionRunList = z.infer<typeof ingestionRunListSchema>;
