import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const optionalString = z.string().min(1).optional();

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  OTEL_SERVICE_NAME: optionalString,
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
});

export const apiEnvSchema = baseEnvSchema.extend({
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_URL: z.url(),
  DATABASE_APP_URL: z.url(),
  CLICKHOUSE_URL: z.url(),
  CLICKHOUSE_DB: z.string().min(1),
  // Read-only user; row policies limit every query to one tenant (ADR-020).
  CLICKHOUSE_READER_USER: z.string().min(1).default('finops_reader'),
  CLICKHOUSE_READER_PASSWORD: z.string().min(1),
  REDIS_URL: z.url(),
  OIDC_ISSUER_URL: z.url(),
  OIDC_API_AUDIENCE: z.string().min(1),
  RATE_LIMIT_TTL_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_TENANT_MAX: z.coerce.number().int().positive().default(3000),
  // Platform identities customers grant read-only access to. Unset in local dev (templates then
  // show placeholders); set per environment at go-live (ADR-017).
  AWS_PLATFORM_ROLE_ARN: optionalString,
  /** Public S3 address of our CloudFormation template; enables the "Open AWS" button. */
  AWS_TEMPLATE_URL: optionalString,
  AZURE_PLATFORM_CLIENT_ID: optionalString,
  GCP_PLATFORM_SERVICE_ACCOUNT: optionalString,
});

/** Server-side settings of the Next.js app (never exposed to the browser). */
export const webEnvSchema = baseEnvSchema.extend({
  WEB_URL: z.url(),
  API_URL: z.url(),
  REDIS_URL: z.url(),
  OIDC_ISSUER_URL: z.url(),
  OIDC_CLIENT_ID: z.string().min(1),
  OIDC_CLIENT_SECRET: z.string().min(1),
  /** Encrypts sessions at rest in Redis; at least 32 characters of randomness. */
  SESSION_SECRET: z.string().min(32),
});

export const workerEnvSchema = baseEnvSchema
  .extend({
    REDIS_URL: z.url(),
    WORKER_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).default(30_000),
    /** finops_worker: reads connections of every tenant, records ingestion runs (ADR-020). */
    DATABASE_WORKER_URL: z.url(),
    CLICKHOUSE_URL: z.url(),
    CLICKHOUSE_DB: z.string().min(1),
    CLICKHOUSE_INGEST_USER: z.string().min(1).default('finops_ingest'),
    CLICKHOUSE_INGEST_PASSWORD: z.string().min(1),
    /** `sample`: generated development data (ADR-017/020); `cloud`: the customer's real exports. */
    INGESTION_SOURCE: z.enum(['sample', 'cloud']).default('sample'),
    /**
     * How `cloud` reaches AWS. `role`: the customer's read-only role. `login`: the developer's own AWS
     * login (`aws login`, AWS_PROFILE), for a development account without the CloudOpt role.
     */
    AWS_ACCESS_MODE: z.enum(['role', 'login']).default('role'),
    AZURE_PLATFORM_CLIENT_ID: optionalString,
    INGESTION_INTERVAL_HOURS: z.coerce.number().int().min(1).max(24).default(6),
    /** Raw billing files as downloaded; relative paths resolve from the workspace root. */
    RAW_STORE_DIR: z.string().min(1).default('.data/raw'),
    /** ECB daily reference rates (CSV). Public data; no credentials. */
    ECB_RATES_URL: z
      .url()
      .default('https://data-api.ecb.europa.eu/service/data/EXR/D..EUR.SP00.A?format=csvdata'),
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.AWS_ACCESS_MODE === 'role', {
    path: ['AWS_ACCESS_MODE'],
    error: 'login is for development only',
  });

/** Migrations and seeding run as the database owner (DATABASE_URL), never as the app role. */
export const dbAdminEnvSchema = baseEnvSchema.extend({
  DATABASE_URL: z.url(),
  OIDC_ISSUER_URL: z.url(),
  /** Local dev and CI: `pnpm db:seed` lets finops_worker log in with this password. */
  POSTGRES_WORKER_PASSWORD: optionalString,
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;
export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export type DbAdminEnv = z.infer<typeof dbAdminEnvSchema>;

/** Thrown when the environment does not match the schema. Lists keys and reasons, never values. */
export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'EnvValidationError';
  }
}

/** Walks up from `startDir` to the workspace root (pnpm-workspace.yaml) looking for a `.env` file. */
export function findEnvFile(startDir: string = process.cwd()): string | undefined {
  let dir = startDir;
  for (;;) {
    const candidate = join(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (existsSync(join(dir, 'pnpm-workspace.yaml')) || parent === dir) return undefined;
    dir = parent;
  }
}

export interface LoadEnvOptions {
  /** Variables to validate. Defaults to process.env after loading the nearest .env file. */
  source?: Record<string, string | undefined>;
}

/**
 * Validates environment variables against a Zod schema. Values already set in the process
 * environment win over the .env file. Empty strings are treated as unset.
 */
export function loadEnv<S extends z.ZodType>(schema: S, options: LoadEnvOptions = {}): z.infer<S> {
  let source = options.source;
  if (!source) {
    const envFile = findEnvFile();
    if (envFile) loadDotenv({ path: envFile, quiet: true });
    source = process.env;
  }

  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ''),
  );

  const result = schema.safeParse(cleaned);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return result.data;
}
