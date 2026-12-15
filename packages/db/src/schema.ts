import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Row-level security, grants, triggers and helper functions live in the hand-written
// migration drizzle/0001_rls.sql. Every tenant-owned table carries tenant_id.

export const memberRole = pgEnum('member_role', [
  'owner',
  'admin',
  'finops_analyst',
  'engineer',
  'viewer',
]);

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Global identities. Keyed by the IdP's issuer + subject; no passwords are ever stored. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    oidcIssuer: text('oidc_issuer').notNull(),
    oidcSubject: text('oidc_subject').notNull(),
    email: text('email'),
    displayName: text('display_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_oidc_identity_uq').on(t.oidcIssuer, t.oidcSubject)],
);

export const memberships = pgTable(
  'memberships',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole('role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.userId] }),
    index('memberships_user_idx').on(t.userId),
  ],
);

/**
 * Append-only record of user and system actions. No foreign keys, so entries outlive the
 * rows they describe. UPDATE and DELETE are rejected by a trigger.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    tenantId: uuid('tenant_id'),
    actorType: text('actor_type').notNull(),
    actorUserId: uuid('actor_user_id'),
    action: text('action').notNull(),
    outcome: text('outcome').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    requestId: text('request_id'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [index('audit_log_tenant_time_idx').on(t.tenantId, t.occurredAt.desc(), t.id)],
);

export const cloudProvider = pgEnum('cloud_provider', ['aws', 'azure', 'gcp']);

export const connectionStatus = pgEnum('connection_status', [
  'pending',
  'healthy',
  'error',
  'disabled',
]);

/**
 * A tenant's link to one AWS account, Azure subscription or GCP billing account. Holds identifiers
 * only, never credentials (CLAUDE.md §6): access is read-only and keyless (role assumption /
 * workload identity federation). `config` is validated by the provider schemas in @finops/contracts.
 */
export const cloudConnections = pgTable(
  'cloud_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    provider: cloudProvider('provider').notNull(),
    name: text('name').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    /** AWS only: the sts:ExternalId the customer's role requires (confused-deputy protection). */
    externalId: text('external_id'),
    status: connectionStatus('status').notNull().default('pending'),
    lastError: text('last_error'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('cloud_connections_tenant_name_uq').on(t.tenantId, t.name),
    index('cloud_connections_tenant_idx').on(t.tenantId, t.createdAt),
  ],
);

export const ingestionTrigger = pgEnum('ingestion_trigger', ['schedule', 'manual']);
export const ingestionSource = pgEnum('ingestion_source', ['sample', 'cloud']);
export const ingestionStatus = pgEnum('ingestion_status', [
  'queued',
  'running',
  'succeeded',
  'failed',
]);

/**
 * One sync of a connection (one or more billing periods). Members of the tenant can read runs;
 * Owners/Admins request manual runs; the worker (finops_worker role) records progress. At most one
 * run per connection is queued or running at a time (partial unique index).
 */
export const ingestionRuns = pgTable(
  'ingestion_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => cloudConnections.id, { onDelete: 'cascade' }),
    trigger: ingestionTrigger('trigger').notNull(),
    /** Set by the worker when the run starts: real cloud data or development sample data. */
    source: ingestionSource('source'),
    status: ingestionStatus('status').notNull().default('queued'),
    /** First day of each billing month loaded (YYYY-MM-DD). */
    periods: date('periods', { mode: 'string' })
      .array()
      .notNull()
      .default(sql`'{}'::date[]`),
    rowsLoaded: bigint('rows_loaded', { mode: 'number' }).notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    requestedBy: uuid('requested_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('ingestion_runs_connection_idx').on(t.connectionId, t.createdAt),
    uniqueIndex('ingestion_runs_one_active_uq')
      .on(t.connectionId)
      .where(sql`status in ('queued', 'running')`),
  ],
);

/**
 * Deleted connections whose analytics data (ClickHouse rows, raw files) the worker still has to
 * remove. Filled by a database trigger when a connection row is deleted (also when its tenant is
 * deleted), so the worker only ever purges on positive evidence of deletion (ADR-020). No foreign
 * keys: the connection and possibly the tenant are gone.
 */
export const connectionPurges = pgTable(
  'connection_purges',
  {
    connectionId: uuid('connection_id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
  },
  (t) => [
    index('connection_purges_pending_idx')
      .on(t.deletedAt)
      .where(sql`purged_at is null`),
  ],
);
