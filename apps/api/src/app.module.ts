import { type ApiEnv } from '@finops/config';
import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { seconds, ThrottlerModule, type ThrottlerStorage } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { InfraModule } from './infra/infra.module.js';
import {
  TENANT_THROTTLER,
  TenantThrottlerGuard,
  USER_THROTTLER,
  UserThrottlerGuard,
} from './infra/throttler.guards.js';
import { RATE_LIMIT_STORAGE } from './infra/tokens.js';
import { AuditInterceptor, AuditModule } from './modules/audit/index.js';
import { ConnectionsModule } from './modules/connections/index.js';
import { CostsModule } from './modules/costs/index.js';
import { HealthModule } from './modules/health/index.js';
import { IngestionModule } from './modules/ingestion/index.js';
import { AuthGuard, IdentityModule } from './modules/identity/index.js';
import { RecommendationsModule } from './modules/recommendations/index.js';
import { TenancyModule, TenantAccessGuard } from './modules/tenancy/index.js';

@Module({})
export class AppModule {
  static register(env: ApiEnv): DynamicModule {
    const ttl = seconds(env.RATE_LIMIT_TTL_SECONDS);
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: env.LOG_LEVEL,
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
            ],
            autoLogging: { ignore: (req) => req.url === '/health/live' },
          },
        }),
        InfraModule.register(env),
        ThrottlerModule.forRootAsync({
          inject: [RATE_LIMIT_STORAGE],
          useFactory: (storage: ThrottlerStorage) => ({
            throttlers: [
              { name: USER_THROTTLER, ttl, limit: env.RATE_LIMIT_MAX },
              { name: TENANT_THROTTLER, ttl, limit: env.RATE_LIMIT_TENANT_MAX },
            ],
            storage,
          }),
        }),
        HealthModule,
        AuditModule,
        IdentityModule,
        TenancyModule,
        ConnectionsModule,
        IngestionModule,
        CostsModule,
        RecommendationsModule,
      ],
      // Guards run in this order on every request (deny by default):
      // authenticate → per-user/IP limit → tenant membership + permission → per-tenant limit.
      providers: [
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
        { provide: APP_GUARD, useClass: TenantAccessGuard },
        { provide: APP_GUARD, useClass: TenantThrottlerGuard },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    };
  }
}
