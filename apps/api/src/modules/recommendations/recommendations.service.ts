import {
  cloudAccountId,
  type Connection,
  MAX_RESOURCES_SHOWN,
  type Recommendation,
  type RecommendationDetail,
  recommendationDetailSchema,
  type RecommendationList,
  recommendationSchema,
  type RequestScansResult,
  type ScanRun,
  scanRunSchema,
  type UpdateRecommendation,
} from '@finops/contracts';
import { type Db, recommendations, scanRuns, withContext } from '@finops/db';
import { totalSaving } from '@finops/recommendations';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { type AppRequest, type Principal, type TenantContext } from '../../common/index.js';
import { errorMessage } from '../../error-message.js';
import { DB } from '../../infra/tokens.js';
import { AuditService } from '../audit/index.js';
import { ConnectionsService } from '../connections/index.js';
import { ScanQueue } from './scan-queue.js';

type Row = typeof recommendations.$inferSelect;
type ScanRow = typeof scanRuns.$inferSelect;

const MAX_LISTED = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Everything a list row needs; the long texts and resource lists stay in the database. */
const SUMMARY = {
  id: recommendations.id,
  connectionId: recommendations.connectionId,
  ruleId: recommendations.ruleId,
  pillar: recommendations.pillar,
  title: recommendations.title,
  severity: recommendations.severity,
  effort: recommendations.effort,
  risk: recommendations.risk,
  confidence: recommendations.confidence,
  status: recommendations.status,
  monthlySaving: recommendations.monthlySaving,
  currency: recommendations.currency,
  resourceCount: recommendations.resourceCount,
  firstSeenAt: recommendations.firstSeenAt,
  lastSeenAt: recommendations.lastSeenAt,
  snoozedUntil: recommendations.snoozedUntil,
  topResources: sql<Row['resources']>`jsonb_path_query_array(${recommendations.resources}, '$[0 to 2]')`, // prettier-ignore
  regions: sql<string[]>`coalesce((select jsonb_agg(distinct r->'region') from jsonb_array_elements(${recommendations.resources}) r where r->>'region' is not null), '[]')`, // prettier-ignore
};
type SummaryRow = Pick<Row, Exclude<keyof typeof SUMMARY, 'topResources' | 'regions'>> & {
  topResources: Row['resources'];
  regions: string[];
};

const accountOf = (connection: Connection | undefined) => ({
  name: connection?.name ?? 'AWS account',
  id: connection ? cloudAccountId(connection) : null,
});

const summaryOf = (row: SummaryRow, connection: Connection | undefined) => ({
  ...row,
  account: accountOf(connection),
  firstSeenAt: row.firstSeenAt.toISOString(),
  lastSeenAt: row.lastSeenAt.toISOString(),
  snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
});
const toRecommendation = (row: SummaryRow, connection: Connection | undefined): Recommendation =>
  recommendationSchema.parse(summaryOf(row, connection));
const toDetail = (row: Row, connection: Connection): RecommendationDetail =>
  recommendationDetailSchema.parse({
    ...summaryOf(
      {
        ...row,
        topResources: row.resources.slice(0, 3),
        regions: [...new Set(row.resources.flatMap((r) => r.region ?? []))].sort(),
      },
      connection,
    ),
    why: row.why,
    check: row.check,
    steps: row.steps,
    command: row.command,
    resources: row.resources.slice(0, MAX_RESOURCES_SHOWN),
    statusNote: row.statusNote,
    statusChangedAt: row.statusChangedAt?.toISOString() ?? null,
  });
const toScan = (row: ScanRow): ScanRun =>
  scanRunSchema.parse({
    ...row,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  });

/** Total per currency (never added together); a resource counts once, with its best saving. */
export function savingsByCurrency(
  rows: Pick<Row, 'currency' | 'monthlySaving' | 'resources'>[],
): RecommendationList['savings'] {
  const byCurrency = Map.groupBy(rows, (r) => r.currency ?? '');
  return [...byCurrency]
    .filter(([currency]) => currency !== '')
    .map(([currency, items]) => ({
      currency,
      monthly: totalSaving(
        items.map((i) => ({ monthlySaving: Number(i.monthlySaving), resources: i.resources })),
      ).toFixed(2),
    }))
    .sort((a, b) => Number(b.monthly) - Number(a.monthly));
}

const scannable = (connections: Connection[]) =>
  connections.filter((c) => c.provider === 'aws' && c.status !== 'disabled');

/** Scan results and what people decided about them (ADR-023). Scans themselves run in the worker. */
@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly connections: ConnectionsService,
    private readonly audit: AuditService,
    private readonly queue: ScanQueue,
  ) {}

  private ctx(principal: Principal, tenant: TenantContext) {
    return { userId: principal.userId, tenantId: tenant.tenantId };
  }

  private async awsConnections(principal: Principal, tenant: TenantContext) {
    return scannable(await this.connections.list(principal, tenant));
  }

  async list(principal: Principal, tenant: TenantContext): Promise<RecommendationList> {
    const all = await this.connections.list(principal, tenant);
    const connections = new Map(all.map((c) => [c.id, c]));
    const { rows, saving, scans } = await withContext(
      this.db,
      this.ctx(principal, tenant),
      async (tx) => ({
        rows: await tx
          .select(SUMMARY)
          .from(recommendations)
          .orderBy(
            recommendations.severity, // enum order: critical first
            sql`${recommendations.monthlySaving} desc nulls last`,
            recommendations.title,
            recommendations.id,
          )
          .limit(MAX_LISTED),
        saving: await tx
          .select({
            currency: recommendations.currency,
            monthlySaving: recommendations.monthlySaving,
            resources: recommendations.resources,
          })
          .from(recommendations)
          .where(
            and(
              inArray(recommendations.status, ['open', 'accepted']),
              isNotNull(recommendations.monthlySaving),
            ),
          )
          .limit(MAX_LISTED),
        scans: await tx
          .selectDistinctOn([scanRuns.connectionId])
          .from(scanRuns)
          .orderBy(scanRuns.connectionId, desc(scanRuns.createdAt)),
      }),
    );
    return {
      recommendations: rows.map((r) => toRecommendation(r, connections.get(r.connectionId))),
      savings: savingsByCurrency(saving),
      scans: scans.map((s) => {
        const { name, id } = accountOf(connections.get(s.connectionId));
        return { ...toScan(s), connectionName: name, accountId: id };
      }),
      scannableConnections: scannable(all).length,
    };
  }

  async get(principal: Principal, tenant: TenantContext, id: string) {
    const [row] = await withContext(this.db, this.ctx(principal, tenant), (tx) =>
      tx.select().from(recommendations).where(eq(recommendations.id, id)),
    );
    // RLS hides other tenants' rows, so "not yours" and "does not exist" look the same.
    if (!row) throw new NotFoundException('Recommendation not found');
    return toDetail(row, await this.connections.get(principal, tenant, row.connectionId));
  }

  async setStatus(
    principal: Principal,
    tenant: TenantContext,
    id: string,
    input: UpdateRecommendation,
    req: AppRequest,
  ): Promise<RecommendationDetail> {
    const changed = await withContext(this.db, this.ctx(principal, tenant), async (tx) => {
      const [before] = await tx
        .select({ status: recommendations.status, ruleId: recommendations.ruleId })
        .from(recommendations)
        .where(eq(recommendations.id, id))
        .for('update');
      if (!before) throw new NotFoundException('Recommendation not found');
      if (before.status === 'resolved') {
        throw new ConflictException('This is already fixed. A scan reopens it if it comes back.');
      }
      const now = new Date();
      const [row] = await tx
        .update(recommendations)
        .set({
          status: input.status,
          statusNote: input.note || null,
          statusChangedBy: principal.userId,
          statusChangedAt: now,
          snoozedUntil: input.snoozeDays
            ? new Date(now.getTime() + input.snoozeDays * DAY_MS)
            : null,
        })
        .where(eq(recommendations.id, id))
        .returning();
      if (!row) throw new NotFoundException('Recommendation not found');
      await this.audit.recordInTx(tx, {
        action: 'recommendation.status',
        outcome: 'success',
        principal,
        tenantId: tenant.tenantId,
        targetType: 'recommendation',
        targetId: id,
        metadata: { rule: before.ruleId, from: before.status, to: input.status },
        request: req,
      });
      return row;
    });
    return toDetail(changed, await this.connections.get(principal, tenant, changed.connectionId));
  }

  /** Records a queued run per AWS connection; a lost job is picked up by the worker's planner. */
  async requestScans(
    principal: Principal,
    tenant: TenantContext,
    req: AppRequest,
  ): Promise<RequestScansResult> {
    const aws = await this.awsConnections(principal, tenant);
    if (aws.length === 0) throw new BadRequestException('Connect an AWS account first');
    const runs = await withContext(this.db, this.ctx(principal, tenant), async (tx) => {
      const rows = await tx
        .insert(scanRuns)
        .values(
          aws.map((c) => ({
            tenantId: tenant.tenantId,
            connectionId: c.id,
            trigger: 'manual' as const,
            requestedBy: principal.userId,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: scanRuns.id });
      if (rows.length > 0) {
        await this.audit.recordInTx(tx, {
          action: 'recommendations.scan',
          outcome: 'success',
          principal,
          tenantId: tenant.tenantId,
          targetType: 'tenant',
          targetId: tenant.tenantId,
          metadata: { runIds: rows.map((r) => r.id) },
          request: req,
        });
      }
      return rows;
    });
    if (runs.length === 0) throw new ConflictException('A scan is already queued or running');
    try {
      for (const { id } of runs) await this.queue.enqueue({ runId: id });
    } catch (error) {
      this.logger.warn(`Could not enqueue scans: ${errorMessage(error)}`);
      throw new ServiceUnavailableException(
        'The scan was recorded but the job queue is unavailable. It will start automatically once the queue is back.',
      );
    }
    return { queued: runs.length };
  }
}
