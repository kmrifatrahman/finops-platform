import { afterEach, describe, expect, it, vi } from 'vitest';
import { type DependencyCheck } from '../../infra/dependency-check.js';
import { CHECK_TIMEOUT_MS, HealthService } from './health.service.js';

const up = (name: DependencyCheck['name']): DependencyCheck => ({
  name,
  check: () => Promise.resolve(),
});

describe('HealthService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports liveness without touching dependencies', () => {
    const check = vi.fn();
    const service = new HealthService([{ name: 'postgres', check }]);
    expect(service.liveness().status).toBe('ok');
    expect(check).not.toHaveBeenCalled();
  });

  it('is ready when every dependency is up', async () => {
    const service = new HealthService([up('postgres'), up('clickhouse'), up('redis')]);
    const result = await service.readiness();
    expect(result.status).toBe('ready');
    expect(Object.keys(result.checks)).toEqual(['postgres', 'clickhouse', 'redis']);
  });

  it('hides failure details from the response', async () => {
    const service = new HealthService([
      up('postgres'),
      up('clickhouse'),
      { name: 'redis', check: () => Promise.reject(new Error('NOAUTH secret-host:6379')) },
    ]);
    const result = await service.readiness();
    expect(result.status).toBe('not_ready');
    expect(result.checks.redis).toMatchObject({ status: 'down', error: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('secret-host');
  });

  it('marks a hanging dependency as timed out', async () => {
    vi.useFakeTimers();
    const service = new HealthService([
      up('postgres'),
      { name: 'clickhouse', check: () => new Promise<void>(() => undefined) },
      up('redis'),
    ]);
    const pending = service.readiness();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS + 1);
    const result = await pending;
    expect(result.checks.clickhouse).toMatchObject({ status: 'down', error: 'timeout' });
  });
});
