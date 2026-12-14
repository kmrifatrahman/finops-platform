import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { catchError, concatMap, from, type Observable } from 'rxjs';
import { AUDIT_KEY, type AppRequest, type AuditOptions } from '../../common/index.js';
import { AuditService, type AuditOutcome } from './audit.service.js';

/** Records @Audited routes after they finish, with their outcome. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const meta = this.reflector.getAllAndOverride<(AuditOptions & { action: string }) | undefined>(
      AUDIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!meta || meta.recordedByService) return next.handle();

    const req = context.switchToHttp().getRequest<AppRequest>();
    const record = (outcome: AuditOutcome, metadata?: Record<string, unknown>) =>
      this.audit.record({
        action: meta.action,
        outcome,
        principal: req.principal ?? null,
        tenantId: req.tenant?.tenantId ?? null,
        request: req,
        ...(metadata ? { metadata } : {}),
      });

    return next.handle().pipe(
      concatMap((value: unknown) => from(record('success').then(() => value))),
      catchError((error: unknown) => {
        const status = error instanceof HttpException ? error.getStatus() : 500;
        return from(
          record(status === 403 ? 'denied' : 'failure', { status }).then(() => {
            throw error;
          }),
        );
      }),
    );
  }
}
