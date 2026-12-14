import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/index.js';
import { TenancyService } from './tenancy.service.js';
import { TenantAccessGuard } from './tenant-access.guard.js';
import { TenantsController } from './tenants.controller.js';

@Module({
  imports: [AuditModule],
  controllers: [TenantsController],
  providers: [TenancyService, TenantAccessGuard],
  exports: [TenancyService, TenantAccessGuard],
})
export class TenancyModule {}
