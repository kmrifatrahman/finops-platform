import {
  type DependencyName,
  type DependencyStatus,
  type Liveness,
  type Readiness,
} from '@finops/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../error-message.js';
import { HEALTH_CHECKS } from '../../infra/tokens.js';
import { type DependencyCheck } from '../../infra/dependency-check.js';

export const CHECK_TIMEOUT_MS = 2_000;

class CheckTimeoutError extends Error {}

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new CheckTimeoutError());
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(@Inject(HEALTH_CHECKS) private readonly checks: DependencyCheck[]) {}

  liveness(): Liveness {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  async readiness(): Promise<Readiness> {
    const results = await Promise.all(this.checks.map((check) => this.run(check)));
    const checks = Object.fromEntries(results) as Record<DependencyName, DependencyStatus>;
    const ready = results.every(([, result]) => result.status === 'up');
    return { status: ready ? 'ready' : 'not_ready', checks };
  }

  private async run(dependency: DependencyCheck): Promise<[DependencyName, DependencyStatus]> {
    const started = performance.now();
    const latency = (): number => Math.round(performance.now() - started);
    try {
      await withTimeout(dependency.check(), CHECK_TIMEOUT_MS);
      return [dependency.name, { status: 'up', latencyMs: latency() }];
    } catch (error) {
      const timedOut = error instanceof CheckTimeoutError;
      // Details go to the log only; the response carries a generic reason.
      this.logger.warn(
        `Readiness check failed for ${dependency.name}: ${timedOut ? 'timeout' : errorMessage(error)}`,
      );
      return [
        dependency.name,
        { status: 'down', latencyMs: latency(), error: timedOut ? 'timeout' : 'unavailable' },
      ];
    }
  }
}
