import { can, type Permission } from '@finops/auth';
import { TENANT_HEADER } from '@finops/contracts';
import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { z } from 'zod';
import {
  type AppRequest,
  PERMISSION_KEY,
  PUBLIC_KEY,
  USER_SCOPED_KEY,
} from '../../common/index.js';
import { AuditService } from '../audit/index.js';
import { TenancyService } from './tenancy.service.js';

const tenantIdSchema = z.uuid();

/**
 * Global guard, deny by default. @Public and @UserScoped routes pass; @RequirePermission routes need
 * a valid X-Tenant-Id, membership of that tenant, and a role that grants the permission. Routes with
 * no policy at all are refused. Non-members and members without the permission get the same 403.
 */
@Injectable()
export class TenantAccessGuard implements CanActivate {
  private readonly logger = new Logger(TenantAccessGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly tenancy: TenancyService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      PERMISSION_KEY,
      targets,
    );
    if (!permission) {
      if (this.reflector.getAllAndOverride<boolean>(USER_SCOPED_KEY, targets)) return true;
      this.logger.error(
        `Route ${context.getClass().name}.${context.getHandler().name} has no access policy`,
      );
      throw new ForbiddenException();
    }

    const req = context.switchToHttp().getRequest<AppRequest>();
    const principal = req.principal;
    if (!principal) throw new UnauthorizedException();

    const header = req.headers[TENANT_HEADER];
    const tenantId = typeof header === 'string' ? header : undefined;
    if (!tenantId || !tenantIdSchema.safeParse(tenantId).success) {
      throw new BadRequestException(`Missing or invalid ${TENANT_HEADER} header`);
    }

    const role = await this.tenancy.roleOf(principal.userId, tenantId);
    if (!role || !can(role, permission)) {
      await this.audit.record({
        action: 'access.denied',
        outcome: 'denied',
        principal,
        // Only members can write into a tenant's log; other attempts are recorded user-level.
        tenantId: role ? tenantId : null,
        metadata: {
          permission,
          requestedTenantId: tenantId,
          member: role !== null,
          route: req.url,
        },
        request: req,
      });
      throw new ForbiddenException();
    }

    req.tenant = { tenantId, role };
    return true;
  }
}
