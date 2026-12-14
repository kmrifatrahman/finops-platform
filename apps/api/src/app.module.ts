import { type ApiEnv } from '@finops/config';
import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { seconds, ThrottlerGuard, ThrottlerModule, type ThrottlerStorage } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { HealthModule } from './health/health.module.js';
import { InfraModule } from './infra/infra.module.js';
import { RATE_LIMIT_STORAGE } from './infra/tokens.js';

@Module({})
export class AppModule {
  static register(env: ApiEnv): DynamicModule {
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
            throttlers: [{ ttl: seconds(env.RATE_LIMIT_TTL_SECONDS), limit: env.RATE_LIMIT_MAX }],
            storage,
          }),
        }),
        HealthModule,
      ],
      // Every route is rate limited unless it opts out with @SkipThrottle().
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    };
  }
}
