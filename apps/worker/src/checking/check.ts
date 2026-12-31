import { type ConnectionChecker, type SourceConnection } from '@finops/connectors';
import { type ConnectionCheckItem } from '@finops/contracts';
import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';

type ConnectionStatus = 'pending' | 'healthy' | 'error' | 'disabled';

export interface CheckTarget {
  connection: SourceConnection;
  status: ConnectionStatus;
  lastSyncAt: Date | null;
  checkStatus: 'queued' | 'running' | 'done';
}

export interface CheckRepository {
  get(connectionId: string): Promise<CheckTarget | null>;
  markRunning(connectionId: string, source: 'sample' | 'cloud'): Promise<void>;
  /** Stores the result and the connection's new status together. */
  finish(connectionId: string, outcome: CheckOutcome, now: Date): Promise<void>;
}

export interface CheckOutcome {
  items: ConnectionCheckItem[];
  error: string | null;
  /** Null leaves the connection's status and message as they are. */
  connection: { status: ConnectionStatus; lastError: string | null } | null;
}

export interface CheckDeps {
  repo: CheckRepository;
  checker: ConnectionChecker;
  startScan(connection: SourceConnection): Promise<void>;
  startSync(connection: SourceConnection): Promise<void>;
  logger: Pick<Logger, 'info' | 'warn'>;
  now?: () => Date;
}

export const CHECK_FAILED_MESSAGE =
  'A temporary problem on our side stopped this check. Please try again in a few minutes.';

/** What a result means for the connection, and what it lets CloudOpt start. */
export function conclude(
  target: Pick<CheckTarget, 'status' | 'lastSyncAt'>,
  items: ConnectionCheckItem[],
): { connection: CheckOutcome['connection']; scan: boolean; sync: boolean } {
  const status = (id: ConnectionCheckItem['id']) => items.find((i) => i.id === id)?.status;
  const failed = items.find((i) => i.status === 'failed');
  const wasWorking = target.status === 'healthy';
  // No access yet simply means that the customer has not finished the setup.
  if (status('access') === 'failed' && target.status === 'pending') {
    return { connection: null, scan: false, sync: false };
  }
  return {
    connection: failed
      ? { status: 'error', lastError: failed.message }
      : { status: 'healthy', lastError: null },
    scan: !wasWorking && ['passed', 'warning'].includes(status('settings') ?? ''),
    sync: status('bills') === 'passed' && (!wasWorking || target.lastSyncAt === null),
  };
}

/** Checks one connection and, the first time it works, starts its first scan and sync. */
export async function checkConnection(
  deps: CheckDeps,
  attempt: { connectionId: string; attempt: number; maxAttempts: number },
): Promise<{ status: 'skipped' | 'done' }> {
  const { repo, checker, logger } = deps;
  const { connectionId } = attempt;
  const target = await repo.get(connectionId);
  if (!target || target.checkStatus === 'done' || target.status === 'disabled') {
    return { status: 'skipped' };
  }
  const now = deps.now ?? (() => new Date());
  await repo.markRunning(connectionId, checker.kind);
  let items: ConnectionCheckItem[];
  try {
    items = await checker.check(target.connection, now());
  } catch (error) {
    logger.warn(
      { connectionId, attempt: attempt.attempt, err: errorMessage(error).slice(0, 500) },
      'connection check failed',
    );
    if (attempt.attempt >= attempt.maxAttempts) {
      const outcome = { items: [], error: CHECK_FAILED_MESSAGE, connection: null };
      await repo.finish(connectionId, outcome, now());
    }
    throw error;
  }
  const result = conclude(target, items);
  await repo.finish(connectionId, { items, error: null, connection: result.connection }, now());
  if (result.scan) await deps.startScan(target.connection);
  if (result.sync) await deps.startSync(target.connection);
  logger.info(
    { connectionId, items: Object.fromEntries(items.map((i) => [i.id, i.status])) },
    'connection checked',
  );
  return { status: 'done' };
}
