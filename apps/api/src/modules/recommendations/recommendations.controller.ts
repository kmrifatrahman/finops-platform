import {
  type RecommendationDetail,
  type RecommendationList,
  type RequestScansResult,
  type UpdateRecommendation,
  updateRecommendationSchema,
} from '@finops/contracts';
import {
  Body,
  Controller,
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
import { RecommendationsService } from './recommendations.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('recommendations')
export class RecommendationsController {
  constructor(private readonly recommendations: RecommendationsService) {}

  @Get()
  @RequirePermission('recommendations:read')
  @Header('Cache-Control', 'no-store')
  list(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
  ): Promise<RecommendationList> {
    return this.recommendations.list(principal, tenant);
  }

  /** Queues a read-only scan of every AWS connection that is not being scanned already. */
  @Post('scan')
  @HttpCode(202)
  @RequirePermission('connections:manage')
  @Audited('recommendations.scan', { recordedByService: true })
  scan(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Req() req: AppRequest,
  ): Promise<RequestScansResult> {
    return this.recommendations.requestScans(principal, tenant, req);
  }

  @Get(':id')
  @RequirePermission('recommendations:read')
  @Header('Cache-Control', 'no-store')
  get(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
  ): Promise<RecommendationDetail> {
    return this.recommendations.get(principal, tenant, id);
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('recommendations:manage')
  @Audited('recommendation.status', { recordedByService: true })
  setStatus(
    @CurrentPrincipal() principal: Principal,
    @CurrentTenant() tenant: TenantContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateRecommendationSchema)) body: UpdateRecommendation,
    @Req() req: AppRequest,
  ): Promise<RecommendationDetail> {
    return this.recommendations.setStatus(principal, tenant, id, body, req);
  }
}
