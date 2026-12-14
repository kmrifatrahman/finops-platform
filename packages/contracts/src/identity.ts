import { z } from 'zod';

export const roleSchema = z.enum(['owner', 'admin', 'finops_analyst', 'engineer', 'viewer']);
export type Role = z.infer<typeof roleSchema>;

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  finops_analyst: 'FinOps Analyst',
  engineer: 'Engineer',
  viewer: 'Viewer',
};

export const tenantMembershipSchema = z.object({
  tenantId: z.uuid(),
  tenantName: z.string(),
  tenantSlug: z.string(),
  role: roleSchema,
});
export type TenantMembership = z.infer<typeof tenantMembershipSchema>;

/** GET /me */
export const meSchema = z.object({
  user: z.object({
    id: z.uuid(),
    email: z.string().nullable(),
    displayName: z.string().nullable(),
  }),
  memberships: z.array(tenantMembershipSchema),
});
export type Me = z.infer<typeof meSchema>;

/** POST /tenants */
export const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(80),
});
export type CreateTenant = z.infer<typeof createTenantSchema>;

export const tenantSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type Tenant = z.infer<typeof tenantSchema>;

/** GET /tenants/current */
export const currentTenantSchema = z.object({ tenant: tenantSchema, role: roleSchema });
export type CurrentTenant = z.infer<typeof currentTenantSchema>;

/** GET /tenants/current/members */
export const memberSchema = z.object({
  userId: z.uuid(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  role: roleSchema,
  joinedAt: z.iso.datetime({ offset: true }),
});
export const membersSchema = z.object({ members: z.array(memberSchema) });
export type Member = z.infer<typeof memberSchema>;

/** GET /audit-log */
export const auditEventSchema = z.object({
  id: z.uuid(),
  occurredAt: z.iso.datetime({ offset: true }),
  actorType: z.string(),
  actorUserId: z.uuid().nullable(),
  action: z.string(),
  outcome: z.enum(['success', 'failure', 'denied']),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

export const auditLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Opaque cursor from a previous page. */
  cursor: z.string().max(200).optional(),
});
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>;

export const auditLogPageSchema = z.object({
  events: z.array(auditEventSchema),
  nextCursor: z.string().nullable(),
});
export type AuditLogPage = z.infer<typeof auditLogPageSchema>;

/** Standard error body returned by the API. */
export const apiErrorSchema = z.object({
  statusCode: z.number().int(),
  error: z.string(),
  message: z.string(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/** Header carrying the tenant a request acts in. */
export const TENANT_HEADER = 'x-tenant-id';
