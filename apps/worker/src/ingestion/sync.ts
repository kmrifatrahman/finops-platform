import { randomUUID } from 'node:crypto';
import { type Readable } from 'node:stream';
import {
  type BillingFile,
  BillingSourceError,
  type BillingSource,
  decodedBody,
} from '@finops/connectors';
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
    format: BillingFile['format'];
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
  | { status: 'cancelled'; reason: string }
  | { status: 'succeeded'; periods: string[]; rowsLoaded: number };

const MAX_ERROR_LENGTH = 500;

/** Shown to the customer for any failure that is not theirs to fix; the detail goes to our logs. */
export const INTERNAL_FAILURE_MESSAGE =
  'A temporary problem on our side stopped this sync. It will be retried automatically; no action is needed.';

/** What the app shows for a failure: the source's own plain message, or the generic one. */
export function userFacingError(error: unknown): string {
  return error instanceof BillingSourceError
    ? error.userMessage.slice(0, MAX_ERROR_LENGTH)
    : INTERNAL_FAILURE_MESSAGE;
}

/** A sync that finds nothing is not a success: the export is missing, elsewhere or not there yet. */
export const NO_FILES_MESSAGE =
  'No billing files were found for this connection. A new cost export can take up to 24 hours to arrive; otherwise check the location of the export. CloudOpt checks again automatically.';

/** How long a new export may take to arrive before its absence counts as a problem. */
const FIRST_EXPORT_MS = 48 * 60 * 60 * 1000;

/** Thrown inside the sync when the connection was deleted meanwhile; ends the run quietly. */
class ConnectionDeleted extends Error {}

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
    const loaded: string[] = [];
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
          // The raw copy is the file exactly as delivered; ClickHouse gets it unzipped.
          await rawStore.put(key, await file.open());
          await loader.load({
            ...slice,
            loadId,
            provider: connection.provider,
            format: file.format,
            body: decodedBody(rawStore.open(key), file.compression),
          });
        }
        // Deleted while we were loading: drop this load instead of making it current. Anything that
        // still slips through is removed by the purge of the deleted connection (ADR-020).
        if (!(await repo.connectionExists(connection.id))) throw new ConnectionDeleted();
        rowsLoaded += await loader.finalize(slice, loadId);
        loaded.push(billingPeriodStart);
      } catch (error) {
        await loader.discard(slice, loadId).catch(() => undefined);
        throw error;
      }
    }
    // Also keeps lastSyncAt empty, so the first sync that does find files still backfills.
    if (loaded.length === 0) throw new BillingSourceError(NO_FILES_MESSAGE);
    await repo.markSucceeded(attempt.runId, loaded, rowsLoaded);
    await repo.markConnectionSynced(connection.id);
    await deps.invalidateTenant(connection.tenantId);
    logger.info(
      { runId: attempt.runId, connectionId: connection.id, periods: loaded, rowsLoaded },
      'connection synced',
    );
    return { status: 'succeeded', periods: loaded, rowsLoaded };
  } catch (error) {
    if (error instanceof ConnectionDeleted) {
      logger.info(
        { runId: attempt.runId, connectionId: connection.id },
        'connection deleted during sync; load discarded',
      );
      return { status: 'cancelled', reason: 'connection deleted' };
    }
    const shown = userFacingError(error);
    if (attempt.attempt >= attempt.maxAttempts) {
      const stillWaiting =
        shown === NO_FILES_MESSAGE &&
        connection.lastSyncAt === null &&
        now().getTime() - connection.createdAt.getTime() < FIRST_EXPORT_MS;
      await repo.markFailed(attempt.runId, stillWaiting ? null : connection.id, shown);
    } else {
      await repo.markRetrying(attempt.runId, shown);
    }
    logger.warn(
      {
        runId: attempt.runId,
        connectionId: connection.id,
        attempt: attempt.attempt,
        err: errorMessage(error).slice(0, MAX_ERROR_LENGTH),
      },
      'connection sync failed',
    );
    throw error;
  }
}

/**
 * Called when the queue fails a sync job for good. Usually our own last attempt already marked the
 * run failed; but when the worker died mid-job repeatedly, BullMQ fails the job as "stalled"
 * without running our code, which would leave the run `running` (button disabled) for hours.
 */
export async function onSyncJobGaveUp(
  deps: { repo: Pick<IngestionRepository, 'failRunIfActive'>; logger: Pick<Logger, 'warn'> },
  job: { runId: string; reason: string },
): Promise<void> {
  if (await deps.repo.failRunIfActive(job.runId, INTERNAL_FAILURE_MESSAGE)) {
    deps.logger.warn({ runId: job.runId, err: job.reason }, 'sync abandoned by the queue');
  }
}
