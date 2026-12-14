import { z } from 'zod';

/** GET /health/live — the process is up. Never touches dependencies. */
export const livenessSchema = z.object({
  status: z.literal('ok'),
  uptimeSeconds: z.number().nonnegative(),
});
export type Liveness = z.infer<typeof livenessSchema>;

export const dependencyNameSchema = z.enum(['postgres', 'clickhouse', 'redis']);
export type DependencyName = z.infer<typeof dependencyNameSchema>;

export const dependencyStatusSchema = z.object({
  status: z.enum(['up', 'down']),
  latencyMs: z.number().nonnegative(),
  /** Short, non-sensitive reason when down (e.g. "timeout", "unreachable"). */
  error: z.string().optional(),
});
export type DependencyStatus = z.infer<typeof dependencyStatusSchema>;

/** GET /health/ready — every dependency is reachable. HTTP 200 when ready, 503 otherwise. */
export const readinessSchema = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.record(dependencyNameSchema, dependencyStatusSchema),
});
export type Readiness = z.infer<typeof readinessSchema>;
