import {
  type Connection,
  type ConnectionCheck,
  type ConnectionCheckResult,
  type CreateConnection,
  createConnectionSchema,
  type Onboarding,
} from '@finops/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  type AppRequest,
  Audited,
  CurrentPrincipal,
  CurrentTenant,
  type Principal,
  RequirePermission,
  type TenantContext,
  ZodValidationPipe,
} from '../../common/index.js';
import { ConnectionsService } from './connections.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('connections')
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get()
  @RequirePermission('connections:read')
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<{ connections: Connection[] }> {
    return { connections: await this.connections.list(principal, tenant) };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('connections:manage')
  @Audited('connection.create', { recordedByService: true })
  create(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Body(new ZodValidationPipe(createConnectionSchema)) body: CreateConnection,
    @Req() req: AppRequest,
  ): Promise<Connection> {
    return this.connections.create(principal, tenant, body, req);
  }

  @Get(':id')
  @RequirePermission('connections:read')
  @Header('Cache-Control', 'no-store')
  get(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
  ): Promise<Connection> {
    return this.connections.get(principal, tenant, id);
  }

  @Get(':id/onboarding')
  @RequirePermission('connections:read')
  @Header('Cache-Control', 'no-store')
  onboarding(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
  ): Promise<Onboarding> {
    return this.connections.onboarding(principal, tenant, id);
  }

  @Get(':id/check')
  @RequirePermission('connections:read')
  @Header('Cache-Control', 'no-store')
  async latestCheck(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
  ): Promise<ConnectionCheckResult> {
    return { check: await this.connections.latestCheck(principal, tenant, id) };
  }

  /** Queues a check. 202: the worker does it; poll the GET for the result. */
  @Post(':id/check')
  @HttpCode(202)
  @RequirePermission('connections:manage')
  @Audited('connection.check', { recordedByService: true })
  check(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
    @Req() req: AppRequest,
  ): Promise<ConnectionCheck> {
    return this.connections.requestCheck(principal, tenant, id, req);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('connections:manage')
  @Audited('connection.delete', { recordedByService: true })
  remove(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
    @Req() req: AppRequest,
  ): Promise<void> {
    return this.connections.remove(principal, tenant, id, req);
  }
}
