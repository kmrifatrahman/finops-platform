import { type AuditEvent, type AuditLogPage, type AuditLogQuery } from '@finops/contracts';
import { auditLog, type Db, type Tx, withContext } from '@finops/db';
import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type AppRequest, type Principal, type TenantContext } from '../../common/index.js';
import { errorMessage } from '../../error-message.js';
import { DB } from '../../infra/tokens.js';

export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface AuditEntry {
  action: string;
  outcome: AuditOutcome;
  principal?: Principal | null;
  /** Null for user-level events (e.g. a denied attempt on a tenant you do not belong to). */
  tenantId?: string | null;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  request?: AppRequest;
}

const cursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

export function encodeCursor(occurredAt: Date, id: string): string {
  return Buffer.from(JSON.stringify([occurredAt.toISOString(), id])).toString('base64url');
}

export function decodeCursor(cursor: string): [Date, string] {
  try {
    const [at, id] = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
    return [new Date(at), id];
  } catch {
    throw new BadRequestException('Invalid cursor');
  }
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Writes inside an existing context transaction, so the entry commits atomically with the change. */
  async recordInTx(tx: Tx, entry: AuditEntry): Promise<void> {
    const req = entry.request;
    await tx.insert(auditLog).values({
      tenantId: entry.tenantId ?? null,
      actorType: entry.principal ? 'user' : 'system',
      actorUserId: entry.principal?.userId ?? null,
      action: entry.action,
      outcome: entry.outcome,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      requestId: req?.id ?? null,
      ip: req?.ip ?? null,
      userAgent: req?.headers['user-agent']?.slice(0, 300) ?? null,
      metadata: entry.metadata ?? {},
    });
  }

  /** Writes in its own transaction. Never throws: a failed audit write is logged as an error. */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await withContext(
        this.db,
        { userId: entry.principal?.userId ?? null, tenantId: entry.tenantId ?? null },
        (tx) => this.recordInTx(tx, entry),
      );
    } catch (error) {
      this.logger.error(`Audit write failed for ${entry.action}: ${errorMessage(error)}`);
    }
  }

  /** Newest first, keyset-paginated. RLS limits this to Owner/Admin of the current tenant. */
  async list(
    principal: Principal,
    tenant: TenantContext,
    query: AuditLogQuery,
  ): Promise<AuditLogPage> {
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await withContext(
      this.db,
      { userId: principal.userId, tenantId: tenant.tenantId },
      (tx) =>
        tx
          .select()
          .from(auditLog)
          .where(
            and(
              eq(auditLog.tenantId, tenant.tenantId),
              after
                ? sql`(${auditLog.occurredAt}, ${auditLog.id}) < (${after[0].toISOString()}::timestamptz, ${after[1]}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(auditLog.occurredAt), desc(auditLog.id))
          .limit(query.limit + 1),
    );

    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      events: page.map((r): AuditEvent => ({
        id: r.id,
        occurredAt: r.occurredAt.toISOString(),
        actorType: r.actorType,
        actorUserId: r.actorUserId,
        action: r.action,
        outcome: r.outcome as AuditEvent['outcome'],
        targetType: r.targetType,
        targetId: r.targetId,
        metadata: r.metadata,
      })),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.occurredAt, last.id) : null,
    };
  }
}
