import {
  BillingSourceError,
  type InventorySource,
  type SourceConnection,
} from '@finops/connectors';
import { type ScanGap } from '@finops/contracts';
import {
  AREA_LABELS,
  AWS_RULES,
  type AwsInventory,
  type BilledCosts,
  evaluate,
  type Evaluation,
} from '@finops/recommendations';
import { type Logger } from 'pino';
import { errorMessage } from '../error-message.js';

export interface ScanSummary {
  resourcesScanned: number;
  regionsScanned: number;
  checksRun: number;
  gaps: ScanGap[];
}

export interface ScanRepository {
  getRun(runId: string): Promise<{ status: string; connection: SourceConnection } | null>;
  markRunning(runId: string, source: 'sample' | 'cloud'): Promise<void>;
  markRetrying(runId: string, error: string): Promise<void>;
  markFailed(runId: string, error: string): Promise<void>;
  /** Stores the findings and ends the run, all or nothing. False when the connection is gone. */
  complete(
    runId: string,
    connection: SourceConnection,
    result: Evaluation,
    summary: ScanSummary,
    now: Date,
  ): Promise<boolean>;
}

export interface ScanDeps {
  repo: ScanRepository;
  source: InventorySource;
  costs(connection: SourceConnection): Promise<BilledCosts | null>;
  logger: Pick<Logger, 'info' | 'warn'>;
  now?: () => Date;
}

export const SCAN_FAILED_MESSAGE =
  'A temporary problem on our side stopped this scan. It will run again automatically; no action is needed.';

export const scanError = (error: unknown): string =>
  error instanceof BillingSourceError ? error.userMessage.slice(0, 500) : SCAN_FAILED_MESSAGE;

export function countResources({ regions, account }: AwsInventory): number {
  return Object.values(regions).reduce(
    (total, r) =>
      total +
      r.instances.length +
      r.volumes.length +
      r.snapshots.length +
      r.images.length +
      r.addresses.length +
      r.natGateways.length +
      r.loadBalancers.length +
      r.securityGroups.length +
      r.databases.length +
      r.functions.length +
      r.logGroups.length,
    account.users.length + account.buckets.length,
  );
}

/** One line per area and reason, with the regions it applies to. */
export function groupGaps(gaps: AwsInventory['gaps']): ScanGap[] {
  const grouped = new Map<string, ScanGap>();
  for (const { area, region, reason } of gaps) {
    const key = `${area} ${reason}`;
    const gap = grouped.get(key) ?? { area: AREA_LABELS[area], regions: [], reason };
    if (region) gap.regions.push(region);
    grouped.set(key, gap);
  }
  return [...grouped.values()].map((g) => ({ ...g, regions: g.regions.sort() }));
}

/** Reads the account, applies every rule and stores what was found. Throws so the queue retries. */
export async function scanConnection(
  deps: ScanDeps,
  attempt: { runId: string; attempt: number; maxAttempts: number },
): Promise<{ status: 'skipped' | 'cancelled' | 'succeeded'; findings?: number }> {
  const { repo, source, logger } = deps;
  const found = await repo.getRun(attempt.runId);
  if (!found || found.status === 'succeeded' || found.status === 'failed')
    return { status: 'skipped' };
  const { connection } = found;
  await repo.markRunning(attempt.runId, source.kind);
  try {
    if (connection.provider !== 'aws') {
      throw new BillingSourceError('Only AWS accounts can be scanned for now.');
    }
    const now = (deps.now ?? (() => new Date()))();
    const inventory = await source.read(connection, now);
    const costs = source.costs ? source.costs() : await deps.costs(connection);
    const result = evaluate(AWS_RULES, inventory, costs);
    const summary: ScanSummary = {
      resourcesScanned: countResources(inventory),
      regionsScanned: Object.keys(inventory.regions).length,
      checksRun: result.checksRun,
      gaps: groupGaps(inventory.gaps),
    };
    if (!(await repo.complete(attempt.runId, connection, result, summary, now))) {
      return { status: 'cancelled' };
    }
    logger.info(
      {
        runId: attempt.runId,
        connectionId: connection.id,
        findings: result.findings.length,
        resources: summary.resourcesScanned,
        gaps: summary.gaps.length,
      },
      'connection scanned',
    );
    return { status: 'succeeded', findings: result.findings.length };
  } catch (error) {
    const shown = scanError(error);
    if (attempt.attempt >= attempt.maxAttempts) await repo.markFailed(attempt.runId, shown);
    else await repo.markRetrying(attempt.runId, shown);
    logger.warn(
      {
        runId: attempt.runId,
        connectionId: connection.id,
        attempt: attempt.attempt,
        err: errorMessage(error).slice(0, 500),
      },
      'connection scan failed',
    );
    throw error;
  }
}
