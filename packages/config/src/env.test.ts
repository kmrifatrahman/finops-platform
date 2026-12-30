import { describe, expect, it } from 'vitest';
import { apiEnvSchema, EnvValidationError, loadEnv, workerEnvSchema } from './env.js';

const validApiEnv = {
  WEB_URL: 'http://localhost:3000',
  DATABASE_APP_URL: 'postgres://finops_app:secret@localhost:5432/finops',
  CLICKHOUSE_URL: 'http://localhost:8123',
  CLICKHOUSE_DB: 'finops',
  CLICKHOUSE_READER_PASSWORD: 'secret',
  REDIS_URL: 'redis://:secret@localhost:6379',
  OIDC_ISSUER_URL: 'http://localhost:8080/realms/finops',
  OIDC_API_AUDIENCE: 'finops-api',
};

describe('loadEnv', () => {
  it('parses a valid API environment and applies defaults', () => {
    const env = loadEnv(apiEnvSchema, { source: { ...validApiEnv, API_PORT: '4100' } });
    expect(env.API_PORT).toBe(4100);
    expect(env.NODE_ENV).toBe('development');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.RATE_LIMIT_MAX).toBe(300);
    expect(env.CLICKHOUSE_READER_USER).toBe('finops_reader');
  });

  it('treats empty strings as unset so optional keys and defaults still apply', () => {
    const env = loadEnv(apiEnvSchema, {
      source: { ...validApiEnv, OTEL_EXPORTER_OTLP_ENDPOINT: '', LOG_LEVEL: '' },
    });
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('reports every invalid key without echoing secret values', () => {
    const source = { ...validApiEnv, REDIS_URL: 'not a url', CLICKHOUSE_READER_PASSWORD: '' };
    let error: unknown;
    try {
      loadEnv(apiEnvSchema, { source });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EnvValidationError);
    const message = (error as EnvValidationError).message;
    expect(message).toContain('REDIS_URL');
    expect(message).toContain('CLICKHOUSE_READER_PASSWORD');
    expect(message).not.toContain('not a url');
    expect(message).not.toContain('secret');
  });

  it('validates the worker environment independently of API-only keys', () => {
    const env = loadEnv(workerEnvSchema, {
      source: {
        REDIS_URL: 'redis://localhost:6379',
        DATABASE_WORKER_URL: 'postgres://finops_worker:secret@localhost:5432/finops',
        CLICKHOUSE_URL: 'http://localhost:8123',
        CLICKHOUSE_DB: 'finops',
        CLICKHOUSE_INGEST_PASSWORD: 'secret',
      },
    });
    expect(env.WORKER_HEARTBEAT_INTERVAL_MS).toBe(30_000);
    expect(env.CLICKHOUSE_INGEST_USER).toBe('finops_ingest');
    expect(env.INGESTION_SOURCE).toBe('sample');
    expect(env.INGESTION_INTERVAL_HOURS).toBe(6);
    expect(env.RAW_STORE_DIR).toBe('.data/raw');
  });

  it('allows a personal AWS login in development only', () => {
    const source = {
      REDIS_URL: 'redis://localhost:6379',
      DATABASE_WORKER_URL: 'postgres://finops_worker:secret@localhost:5432/finops',
      CLICKHOUSE_URL: 'http://localhost:8123',
      CLICKHOUSE_DB: 'finops',
      CLICKHOUSE_INGEST_PASSWORD: 'secret',
      AWS_ACCESS_MODE: 'login',
    };
    expect(
      loadEnv(workerEnvSchema, { source: { ...source, NODE_ENV: 'development' } }).AWS_ACCESS_MODE,
    ).toBe('login');
    expect(() =>
      loadEnv(workerEnvSchema, { source: { ...source, NODE_ENV: 'production' } }),
    ).toThrow(EnvValidationError);
  });
});
