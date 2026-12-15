import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';
import { type RawStore } from './raw-store.js';
import { type IngestionRepository } from './repository.js';

export interface PurgeDeps {
  repo: Pick<IngestionRepository, 'pendingPurges' | 'markPurged'>;
  rawStore: Pick<RawStore, 'removeConnection'>;
  /** Removes the connection's ClickHouse rows (line items and rollup). */
  purgeAnalytics(target: { tenantId: string; connectionId: string }): Promise<void>;
  invalidateTenant(tenantId: string): Promise<void>;
  logger: Pick<Logger, 'info' | 'warn'>;
}

const BATCH = 20;

/**
 * Removes the cost data and raw files of connections Postgres recorded as deleted (the
 * connection_purges trigger), then marks them purged. Only positive evidence of deletion leads to
 * a purge, never "not found in Postgres", so a visibility bug cannot wipe live data. A failure is
 * logged and retried on the next run.
 */
export async function purgeDeletedConnections(
  deps: PurgeDeps,
): Promise<{ purged: number; failed: number }> {
  let purged = 0;
  let failed = 0;
  for (const target of await deps.repo.pendingPurges(BATCH)) {
    try {
      await deps.purgeAnalytics(target);
      await deps.rawStore.removeConnection(target);
      await deps.invalidateTenant(target.tenantId);
      await deps.repo.markPurged(target.connectionId);
      purged += 1;
    } catch (error) {
      failed += 1;
      deps.logger.warn(
        { connectionId: target.connectionId, err: errorMessage(error) },
        'connection purge failed; will retry',
      );
    }
  }
  if (purged + failed > 0) deps.logger.info({ purged, failed }, 'deleted connections purged');
  return { purged, failed };
}
