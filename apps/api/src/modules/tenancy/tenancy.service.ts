import {
  type CreateTenant,
  type CurrentTenant,
  type Member,
  type Role,
  type Tenant,
} from '@finops/contracts';
import { createTenant, type Db, memberships, tenants, users, withContext } from '@finops/db';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type AppRequest, type Principal, type TenantContext } from '../../common/index.js';
import { DB } from '../../infra/tokens.js';
import { AuditService } from '../audit/index.js';
import { slugify, withRandomSuffix } from './slug.js';

const UNIQUE_VIOLATION = '23505';

const isUniqueViolation = (error: unknown): boolean =>
  (error as { cause?: { code?: unknown } } | null)?.cause?.code === UNIQUE_VIOLATION;

const toTenant = (row: typeof tenants.$inferSelect): Tenant => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  createdAt: row.createdAt.toISOString(),
});

@Injectable()
export class TenancyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  /** The user's role in the tenant, or null if they are not a member. */
  async roleOf(userId: string, tenantId: string): Promise<Role | null> {
    const [row] = await withContext(this.db, { userId }, (tx) =>
      tx
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))),
    );
    return row?.role ?? null;
  }

  /** Creates a tenant with the caller as Owner; the audit entry commits in the same transaction. */
  async create(principal: Principal, input: CreateTenant, req: AppRequest): Promise<Tenant> {
    let slug = slugify(input.name);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await withContext(this.db, { userId: principal.userId }, async (tx) => {
          const id = await createTenant(tx, input.name, slug);
          await tx.execute(sql`select set_config('app.tenant_id', ${id}, true)`);
          await this.audit.recordInTx(tx, {
            action: 'tenant.create',
            outcome: 'success',
            principal,
            tenantId: id,
            targetType: 'tenant',
            targetId: id,
            metadata: { name: input.name, slug },
            request: req,
          });
          const [row] = await tx.select().from(tenants).where(eq(tenants.id, id));
          if (!row) throw new Error('created tenant not visible');
          return toTenant(row);
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        slug = withRandomSuffix(slugify(input.name));
      }
    }
    throw new ConflictException('Could not find a free slug for this tenant name');
  }

  async current(principal: Principal, tenant: TenantContext): Promise<CurrentTenant> {
    const [row] = await withContext(
      this.db,
      { userId: principal.userId, tenantId: tenant.tenantId },
      (tx) => tx.select().from(tenants).where(eq(tenants.id, tenant.tenantId)),
    );
    if (!row) throw new Error('tenant not visible to a verified member');
    return { tenant: toTenant(row), role: tenant.role };
  }

  members(principal: Principal, tenant: TenantContext): Promise<Member[]> {
    return withContext(
      this.db,
      { userId: principal.userId, tenantId: tenant.tenantId },
      async (tx) => {
        const rows = await tx
          .select({
            userId: users.id,
            email: users.email,
            displayName: users.displayName,
            role: memberships.role,
            joinedAt: memberships.createdAt,
          })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(memberships.tenantId, tenant.tenantId))
          .orderBy(asc(users.displayName), asc(users.email));
        return rows.map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString() }));
      },
    );
  }
}
