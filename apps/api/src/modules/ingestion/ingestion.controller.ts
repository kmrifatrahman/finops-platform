import { type IngestionRun, type IngestionRunList } from '@finops/contracts';
import { Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import {
  type AppRequest,
  Audited,
  CurrentPrincipal,
  CurrentTenant,
  type Principal,
  RequirePermission,
  type TenantContext,
} from '../../common/index.js';
import { IngestionService } from './ingestion.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('connections/:id')
export class IngestionController {
  constructor(private readonly ingestion: IngestionService) {}

  @Get('runs')
  @RequirePermission('connections:read')
  @Header('Cache-Control', 'no-store')
  async runs(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
  ): Promise<IngestionRunList> {
    return { runs: await this.ingestion.listRuns(principal, tenant, id) };
  }

  /** Queues a sync now. 202: the worker does the work; poll `runs` for progress. */
  @Post('sync')
  @HttpCode(202)
  @RequirePermission('connections:manage')
  @Audited('connection.sync', { recordedByService: true })
  sync(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
    @Req() req: AppRequest,
  ): Promise<IngestionRun> {
    return this.ingestion.requestSync(principal, tenant, id, req);
  }
}
