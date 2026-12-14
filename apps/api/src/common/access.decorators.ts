import { type Permission } from '@finops/auth';
import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { type AppRequest, type Principal, type TenantContext } from './request-context.js';

// Every route must declare exactly one access policy; routes without one are denied (deny by default).
export const PUBLIC_KEY = 'access:public';
export const USER_SCOPED_KEY = 'access:user';
export const PERMISSION_KEY = 'access:permission';
export const AUDIT_KEY = 'audit:action';

/** No authentication (health checks only). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Any signed-in user, not tied to a tenant (e.g. GET /me, POST /tenants). */
export const UserScoped = () => SetMetadata(USER_SCOPED_KEY, true);

/** Signed-in member of the X-Tenant-Id tenant whose role grants `permission`. */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(PERMISSION_KEY, permission);

export interface AuditOptions {
  /** The service writes the audit entry itself (in the same transaction as the change). */
  recordedByService?: boolean;
}

/** Marks a route as audited. Every non-GET route must carry this (enforced by a test). */
export const Audited = (action: string, options: AuditOptions = {}) =>
  SetMetadata(AUDIT_KEY, { action, ...options });

export const CurrentPrincipal = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Principal => {
    const principal = ctx.switchToHttp().getRequest<AppRequest>().principal;
    if (!principal) throw new UnauthorizedException();
    return principal;
  },
);

export const CurrentTenant = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): TenantContext => {
    const tenant = ctx.switchToHttp().getRequest<AppRequest>().tenant;
    if (!tenant) throw new ForbiddenException();
    return tenant;
  },
);
