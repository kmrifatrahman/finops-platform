import { createClient, type ClickHouseClient } from '@clickhouse/client';
import { clickHouseLogger } from '@finops/analytics';
import { createAccessTokenVerifier } from '@finops/auth';
import { createDb } from '@finops/db';
import { type ApiEnv, throttledErrorLog, type ThrottledFields } from '@finops/config';
import {
  type DynamicModule,
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import pg from 'pg';
import { errorMessage } from '../error-message.js';
import { type DependencyCheck } from './dependency-check.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';
import {
  ACCESS_TOKEN_VERIFIER,
  API_ENV,
  CLICKHOUSE,
  DB,
  HEALTH_CHECKS,
  PG_POOL,
  RATE_LIMIT_STORAGE,
  REDIS,
} from './tokens.js';

/** "ECONNREFUSED (12 more since last logged)": one line per repeating error (ADR-020). */
const describe = ({ err, suppressed }: ThrottledFields) =>
  suppressed ? `${err} (${String(suppressed)} more since last logged)` : err;

/** Closes infrastructure clients when the app shuts down. */
@Injectable()
class InfraLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(CLICKHOUSE) private readonly clickhouse: ClickHouseClient,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    this.redis.disconnect();
    await Promise.allSettled([this.pool.end(), this.clickhouse.close()]);
  }
}

/**
 * Shared clients for Postgres, ClickHouse and Redis. All connect lazily, so the API starts
 * (and reports not-ready) even when a dependency is down.
 */
@Global()
@Module({})
export class InfraModule {
  static register(env: ApiEnv): DynamicModule {
    const logger = new Logger(InfraModule.name);
    return {
      module: InfraModule,
      providers: [
        { provide: API_ENV, useValue: env },
        {
          provide: PG_POOL,
          useFactory: () => {
            // Runtime role without BYPASSRLS; tenant isolation is enforced by RLS (ADR-003).
            const pool = new pg.Pool({
              connectionString: env.DATABASE_APP_URL,
              max: 10,
              connectionTimeoutMillis: 2_000,
              idleTimeoutMillis: 30_000,
            });
            pool.on('error', (error) => {
              logger.warn(`Idle Postgres client error: ${errorMessage(error)}`);
            });
            return pool;
          },
        },
        { provide: DB, inject: [PG_POOL], useFactory: (pool: pg.Pool) => createDb(pool) },
        {
          provide: ACCESS_TOKEN_VERIFIER,
          useFactory: () =>
            createAccessTokenVerifier({
              issuer: env.OIDC_ISSUER_URL,
              audience: env.OIDC_API_AUDIENCE,
            }),
        },
        {
          provide: CLICKHOUSE,
          useFactory: () =>
            createClient({
              url: env.CLICKHOUSE_URL,
              // Read-only user; row policies need SQL_tenant_id on every tenant query (ADR-020).
              username: env.CLICKHOUSE_READER_USER,
              password: env.CLICKHOUSE_READER_PASSWORD,
              database: env.CLICKHOUSE_DB,
              request_timeout: 5_000,
              log: {
                LoggerClass: clickHouseLogger({
                  warn: (fields, msg) => {
                    logger.warn(`${msg}: ${describe(fields)}`);
                  },
                }),
              },
            }),
        },
        {
          provide: REDIS,
          useFactory: () => {
            const redis = new Redis(env.REDIS_URL, {
              lazyConnect: true,
              connectTimeout: 2_000,
              maxRetriesPerRequest: 1,
            });
            redis.on(
              'error',
              throttledErrorLog((fields) => {
                logger.warn(`Redis error: ${describe(fields)}`);
              }),
            );
            return redis;
          },
        },
        {
          provide: RATE_LIMIT_STORAGE,
          inject: [REDIS],
          useFactory: (redis: Redis) => new RedisThrottlerStorage(redis),
        },
        {
          provide: HEALTH_CHECKS,
          inject: [PG_POOL, CLICKHOUSE, REDIS],
          useFactory: (pool: pg.Pool, clickhouse: ClickHouseClient, redis: Redis) =>
            [
              {
                name: 'postgres',
                check: async () => {
                  await pool.query('SELECT 1');
                },
              },
              {
                name: 'clickhouse',
                check: async () => {
                  await clickhouse.command({ query: 'SELECT 1' });
                },
              },
              {
                name: 'redis',
                check: async () => {
                  await redis.ping();
                },
              },
            ] satisfies DependencyCheck[],
        },
        InfraLifecycle,
      ],
      exports: [
        API_ENV,
        PG_POOL,
        DB,
        ACCESS_TOKEN_VERIFIER,
        CLICKHOUSE,
        REDIS,
        RATE_LIMIT_STORAGE,
        HEALTH_CHECKS,
      ],
    };
  }
}
