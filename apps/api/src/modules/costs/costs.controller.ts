import { type CostSummary } from '@finops/contracts';
import { Controller, Get, Header } from '@nestjs/common';
import { CurrentTenant, RequirePermission, type TenantContext } from '../../common/index.js';
import { CostsService } from './costs.service.js';

@Controller('costs')
export class CostsController {
  constructor(private readonly costs: CostsService) {}

  /** The dashboard's figures: recent months, daily trend and where the money goes. */
  @Get('summary')
  @RequirePermission('costs:read')
  @Header('Cache-Control', 'no-store')
  summary(@CurrentTenant() tenant: TenantContext): Promise<CostSummary> {
    return this.costs.summary(tenant.tenantId);
  }
}
