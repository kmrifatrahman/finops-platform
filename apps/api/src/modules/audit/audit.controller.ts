import { type AuditLogPage, type AuditLogQuery, auditLogQuerySchema } from '@finops/contracts';
import { Controller, Get, Query } from '@nestjs/common';
import {
  Audited,
  CurrentPrincipal,
  CurrentTenant,
  type Principal,
  RequirePermission,
  type TenantContext,
  ZodValidationPipe,
} from '../../common/index.js';
import { AuditService } from './audit.service.js';

@Controller('audit-log')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** Reading the audit log is itself a privileged read, so it is audited too. */
  @Get()
  @RequirePermission('audit:read')
  @Audited('audit_log.read')
  list(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Query(new ZodValidationPipe(auditLogQuerySchema)) query: AuditLogQuery,
  ): Promise<AuditLogPage> {
    return this.audit.list(principal, tenant, query);
  }
}
