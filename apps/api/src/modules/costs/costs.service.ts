import { type ClickHouseClient } from '@clickhouse/client';
import { runTenantQuery, TenantCache } from '@finops/analytics';
import { type CostSummary } from '@finops/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Redis } from 'ioredis';
import { errorMessage } from '../../error-message.js';
import { CLICKHOUSE, REDIS } from '../../infra/tokens.js';
import { buildSummary, summaryPeriods } from './summary.js';

/** Cost figures from ClickHouse, always limited to one tenant (tenant-query.ts, row policies). */
@Injectable()
export class CostsService {
  private readonly logger = new Logger(CostsService.name);
  private readonly cache: TenantCache;

  constructor(
    @Inject(CLICKHOUSE) private readonly ch: ClickHouseClient,
    @Inject(REDIS) redis: Redis,
  ) {
    this.cache = new TenantCache(redis);
  }

  summary(tenantId: string, now = new Date()): Promise<CostSummary> {
    const periods = summaryPeriods(now);
    return this.cache.wrap(
      tenantId,
      'cost-summary',
      periods,
      () => this.compute(tenantId, periods),
      (error) => {
        this.logger.warn(`Cost cache unavailable: ${errorMessage(error)}`);
      },
    );
  }

  private async compute(tenantId: string, periods: string[]): Promise<CostSummary> {
    const base = {
      tenantId,
      table: 'cost_daily' as const,
      // Bills can hold charges dated outside their month (e.g. a yearly renewal), so months are
      // chosen by billing period and the charge date is left wide open.
      from: '2000-01-01',
      to: '2099-12-31',
      filters: { billing_period_start: periods },
      limit: 10_000,
    };
    const by = (dimension: 'service_name' | 'region_id' | 'sub_account_id') =>
      runTenantQuery(this.ch, {
        ...base,
        groupBy: ['billing_currency', 'billing_period_start', dimension],
        measures: ['billed_cost'],
      });
    const [months, daily, service, region, account] = await Promise.all([
      runTenantQuery(this.ch, {
        ...base,
        groupBy: ['billing_currency', 'billing_period_start'],
        measures: ['billed_cost', 'effective_cost'],
      }),
      runTenantQuery(this.ch, {
        ...base,
        groupBy: ['billing_currency', 'billing_period_start', 'charge_date'],
        measures: ['effective_cost'],
      }),
      by('service_name'),
      by('region_id'),
      by('sub_account_id'),
    ]);
    return buildSummary({ months, daily, service, region, account });
  }
}
