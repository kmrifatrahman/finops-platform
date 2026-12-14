import { describe, expect, it } from 'vitest';
import { livenessSchema, readinessSchema } from './health.js';

describe('health contracts', () => {
  it('accepts a liveness payload', () => {
    expect(livenessSchema.parse({ status: 'ok', uptimeSeconds: 12.5 })).toEqual({
      status: 'ok',
      uptimeSeconds: 12.5,
    });
  });

  it('accepts a readiness payload with a failing dependency', () => {
    const payload = {
      status: 'not_ready',
      checks: {
        postgres: { status: 'up', latencyMs: 3 },
        clickhouse: { status: 'down', latencyMs: 1000, error: 'timeout' },
        redis: { status: 'up', latencyMs: 1 },
      },
    };
    expect(readinessSchema.parse(payload)).toEqual(payload);
  });

  it('rejects unknown dependency names and statuses', () => {
    expect(
      readinessSchema.safeParse({
        status: 'ready',
        checks: { mysql: { status: 'up', latencyMs: 1 } },
      }).success,
    ).toBe(false);
    expect(readinessSchema.safeParse({ status: 'maybe', checks: {} }).success).toBe(false);
  });
});
