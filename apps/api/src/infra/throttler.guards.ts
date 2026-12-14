import { Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerRequest } from '@nestjs/throttler';
import { type AppRequest } from '../common/index.js';

export const USER_THROTTLER = 'default';
export const TENANT_THROTTLER = 'tenant';

/**
 * Rate limiting runs in two places (ADR-009):
 *  - UserThrottlerGuard, after authentication and before tenant checks: per user, or per IP when
 *    anonymous, so a caller cannot hammer the database with tenant lookups.
 *  - TenantThrottlerGuard, after the tenant is verified: per tenant, so one tenant cannot starve
 *    others. It never counts unverified X-Tenant-Id values.
 */
abstract class SingleThrottlerGuard extends ThrottlerGuard {
  protected abstract readonly throttlerName: string;

  protected override handleRequest(props: ThrottlerRequest): Promise<boolean> {
    if (props.throttler.name !== this.throttlerName) return Promise.resolve(true);
    return super.handleRequest(props);
  }
}

@Injectable()
export class UserThrottlerGuard extends SingleThrottlerGuard {
  protected readonly throttlerName = USER_THROTTLER;

  protected override getTracker(req: Record<string, unknown>): Promise<string> {
    const { principal, ip } = req as unknown as AppRequest;
    return Promise.resolve(principal ? `user:${principal.userId}` : `ip:${ip}`);
  }
}

@Injectable()
export class TenantThrottlerGuard extends SingleThrottlerGuard {
  protected readonly throttlerName = TENANT_THROTTLER;

  protected override handleRequest(props: ThrottlerRequest): Promise<boolean> {
    const req = props.context.switchToHttp().getRequest<AppRequest>();
    if (!req.tenant) return Promise.resolve(true);
    return super.handleRequest(props);
  }

  protected override getTracker(req: Record<string, unknown>): Promise<string> {
    return Promise.resolve(`tenant:${(req as unknown as AppRequest).tenant?.tenantId ?? 'none'}`);
  }
}
