import { randomUUID } from 'node:crypto';
import { type Readable } from 'node:stream';
import { type BillingSource } from '@finops/connectors';
import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';
import { periodsToSync } from './periods.js';
import { type RawStore } from './raw-store.js';
import { type IngestionRepository } from './repository.js';

/** ClickHouse operations the sync needs (bound to the ingest user in main.ts). */
export interface Loader {
  load(input: {
    tenantId: string;
    connectionId: string;
    billingPeriodStart: string;
    loadId: string;
    provider: 'aws' | 'azure' | 'gcp';
    format: 'focus-csv' | 'gcp-csv';
    body: Readable;
  }): Promise<void>;
  finalize(
    slice: { tenantId: string; connectionId: string; billingPeriodStart: string },
    loadId: string,
  ): Promise<number>;
  discard(
    slice: { tenantId: string; connectionId: string; billingPeriodStart: string },
    loadId: string,
  ): Promise<void>;
}

export interface SyncDeps {
  repo: IngestionRepository;
  source: BillingSource;
  rawStore: RawStore;
  loader: Loader;
  /** Drops the tenant's cached dashboard queries once new data is in. */
  invalidateTenant(tenantId: string): Promise<void>;
  logger: Pick<Logger, 'info' | 'warn'>;
  now?: () => Date;
}

export interface SyncAttempt {
  runId: string;
  /** 1-based attempt number and the job's maximum. */
  attempt: number;
  maxAttempts: number;
}

export type SyncResult =
  | { status: 'skipped'; reason: string }
  | { status: 'succeeded'; periods: string[]; rowsLoaded: number };

const MAX_ERROR_LENGTH = 500;

/**
 * Syncs one connection: for each billing month, fetch the files, keep the raw copy, load them under
 * a new load id and make that load current (restatement-safe, ADR-020). Throws on failure so the
 * queue retries; the last attempt marks the run and the connection as failed.
 */
export async function syncConnection(deps: SyncDeps, attempt: SyncAttempt): Promise<SyncResult> {
  const { repo, source, rawStore, loader, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const found = await repo.getRun(attempt.runId);
  if (!found) return { status: 'skipped', reason: 'run not found' };
  if (found.run.status === 'succeeded' || found.run.status === 'failed') {
    return { status: 'skipped', reason: `run already ${found.run.status}` };
  }
  const { connection } = found;
  await repo.markRunning(attempt.runId, source.kind);

  try {
    const periods = periodsToSync(now(), connection.lastSyncAt === null);
    let rowsLoaded = 0;
    for (const billingPeriodStart of periods) {
      const slice = {
        tenantId: connection.tenantId,
        connectionId: connection.id,
        billingPeriodStart,
      };
      const files = await source.listFiles(connection, billingPeriodStart);
      if (files.length === 0) continue;
      const loadId = randomUUID();
      try {
        for (const file of files) {
          const key = { ...slice, loadId, fileName: file.name };
          await rawStore.put(key, file.open());
          await loader.load({
            ...slice,
            loadId,
            provider: connection.provider,
            format: file.format,
            body: rawStore.open(key),
          });
        }
        rowsLoaded += await loader.finalize(slice, loadId);
      } catch (error) {
        await loader.discard(slice, loadId).catch(() => undefined);
        throw error;
      }
    }
    await repo.markSucceeded(attempt.runId, periods, rowsLoaded);
    await repo.markConnectionSynced(connection.id);
    await deps.invalidateTenant(connection.tenantId);
    logger.info(
      { runId: attempt.runId, connectionId: connection.id, periods, rowsLoaded },
      'connection synced',
    );
    return { status: 'succeeded', periods, rowsLoaded };
  } catch (error) {
    const message = errorMessage(error).slice(0, MAX_ERROR_LENGTH);
    if (attempt.attempt >= attempt.maxAttempts) {
      await repo.markFailed(attempt.runId, connection.id, message);
    } else {
      await repo.markRetrying(attempt.runId, message);
    }
    logger.warn(
      { runId: attempt.runId, connectionId: connection.id, attempt: attempt.attempt, err: message },
      'connection sync failed',
    );
    throw error;
  }
}
