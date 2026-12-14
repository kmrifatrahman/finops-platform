import 'reflect-metadata';
import { type ApiEnv, apiEnvSchema } from '@finops/config';
import { readinessSchema } from '@finops/contracts';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ThrottlerStorageService } from '@nestjs/throttler';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';
import { type DependencyCheck } from './infra/dependency-check.js';
import { HEALTH_CHECKS, RATE_LIMIT_STORAGE } from './infra/tokens.js';

const testEnv: ApiEnv = apiEnvSchema.parse({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  WEB_URL: 'http://localhost:3000',
  DATABASE_APP_URL: 'postgres://app:pw@127.0.0.1:1/finops',
  CLICKHOUSE_URL: 'http://127.0.0.1:1',
  CLICKHOUSE_DB: 'finops',
  CLICKHOUSE_USER: 'finops',
  CLICKHOUSE_PASSWORD: 'pw',
  REDIS_URL: 'redis://127.0.0.1:1',
  OIDC_ISSUER_URL: 'http://127.0.0.1:1/realms/finops',
  OIDC_API_AUDIENCE: 'finops-api',
  RATE_LIMIT_MAX: '3',
});

const allUp: DependencyCheck[] = [
  { name: 'postgres', check: () => Promise.resolve() },
  { name: 'clickhouse', check: () => Promise.resolve() },
  { name: 'redis', check: () => Promise.resolve() },
];

let app: NestFastifyApplication | undefined;

async function createApp(checks: DependencyCheck[] = allUp): Promise<NestFastifyApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(testEnv)] })
    .overrideProvider(HEALTH_CHECKS)
    .useValue(checks)
    .overrideProvider(RATE_LIMIT_STORAGE)
    .useValue(new ThrottlerStorageService())
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), {
    logger: false,
  });
  await configureApp(app, testEnv);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('API (HTTP)', () => {
  it('GET /health/live returns ok with security headers', async () => {
    const server = await createApp();
    const res = await server.inject({ method: 'GET', url: '/health/live' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /health/ready returns 200 and a contract-valid body when all dependencies are up', async () => {
    const server = await createApp();
    const res = await server.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(readinessSchema.parse(res.json()).status).toBe('ready');
  });

  it('GET /health/ready returns 503 when a dependency is down', async () => {
    const server = await createApp([
      ...allUp.slice(0, 2),
      { name: 'redis', check: () => Promise.reject(new Error('down')) },
    ]);
    const res = await server.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(503);
    expect(readinessSchema.parse(res.json()).checks.redis.status).toBe('down');
  });

  it('rate limits /health/ready but never /health/live', async () => {
    const server = await createApp();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await server.inject({ method: 'GET', url: '/health/ready' })).statusCode);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    const live = await server.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);
  });

  it('rejects protected routes without a bearer token', async () => {
    const server = await createApp();
    const res = await server.inject({ method: 'GET', url: '/me' });
    expect(res.statusCode).toBe(401);
  });

  it('never allows CORS for a foreign origin', async () => {
    const server = await createApp();
    const allowed = await server.inject({
      method: 'GET',
      url: '/health/live',
      headers: { origin: 'http://localhost:3000' },
    });
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const denied = await server.inject({
      method: 'GET',
      url: '/health/live',
      headers: { origin: 'https://evil.example' },
    });
    // A fixed origin is always returned, so browsers on any other origin reject the response.
    expect(denied.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });
});
