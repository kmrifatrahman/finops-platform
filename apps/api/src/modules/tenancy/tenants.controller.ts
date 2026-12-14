import {
  type CreateTenant,
  createTenantSchema,
  type CurrentTenant as CurrentTenantResponse,
  type Member,
  type Tenant,
} from '@finops/contracts';
import { Body, Controller, Get, Header, HttpCode, Post, Req } from '@nestjs/common';
import {
  type AppRequest,
  Audited,
  CurrentPrincipal,
  CurrentTenant,
  type Principal,
  RequirePermission,
  type TenantContext,
  UserScoped,
  ZodValidationPipe,
} from '../../common/index.js';
import { TenancyService } from './tenancy.service.js';

@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenancy: TenancyService) {}

  @Post()
  @HttpCode(201)
  @UserScoped()
  @Audited('tenant.create', { recordedByService: true })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodValidationPipe(createTenantSchema)) body: CreateTenant,
    @Req() req: AppRequest,
  ): Promise<Tenant> {
    return this.tenancy.create(principal, body, req);
  }

  @Get('current')
  @RequirePermission('tenant:read')
  @Header('Cache-Control', 'no-store')
  current(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<CurrentTenantResponse> {
    return this.tenancy.current(principal, tenant);
  }

  @Get('current/members')
  @RequirePermission('members:read')
  @Header('Cache-Control', 'no-store')
  async members(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<{ members: Member[] }> {
    return { members: await this.tenancy.members(principal, tenant) };
  }
}
