# Architecture Decision Log

Short ADRs. Newest at the bottom. Status: Proposed / Accepted / Superseded.

## ADR-001 — TypeScript across the whole stack (Accepted, 2026-12-14)
**Context:** The original plan used an ASP.NET Core backend with a Next.js frontend: two languages, more ceremony per feature.
**Decision:** TypeScript everywhere: Next.js (web), NestJS on the Fastify adapter (API), BullMQ workers, shared Zod contracts.
**Why:** One language and shared types make the team faster; Fastify is one of the fastest Node HTTP servers; the heavy
lifting is in ClickHouse, so backend language speed is not the bottleneck.
**Consequences:** Python may be added later as an isolated worker only if an AI/forecasting model needs it (new ADR required).

## ADR-002 — BullMQ on Redis instead of Azure Service Bus (Accepted, 2026-12-14)
**Context:** We already need Redis for caching and rate limiting.
**Decision:** Use BullMQ for job queues, schedules and retries.
**Why:** One fewer managed service, runs identically locally and in the cloud, good TypeScript support.
**Consequences:** Redis needs persistence (AOF) and high availability in production. Revisit if cross-service event fan-out grows.

## ADR-003 — Drizzle ORM with Postgres Row-Level Security (Accepted, 2026-12-14)
**Decision:** Drizzle for schema and migrations; tenant isolation enforced by RLS using a per-request `app.tenant_id` setting.
**Why:** Lightweight and SQL-close (fast, predictable queries); RLS makes isolation a database guarantee, not just app code.

## ADR-004 — OIDC with Keycloak for local development (Accepted, 2026-12-14)
**Decision:** Keycloak in docker compose for local dev; Entra ID / Entra External ID or any OIDC IdP in production. No custom password storage.
**Why:** No app registration needed to start; the same OIDC code path works in production.

## ADR-005 — ClickHouse for cost and usage analytics (Accepted, 2026-12-14)
**Decision:** FOCUS-normalised cost data, usage and metrics in ClickHouse with materialised daily rollups; Postgres holds OLTP data only.
**Why:** Sub-second aggregations over large billing datasets; meets the performance budget in CLAUDE.md §5.

## ADR-006 — Infrastructure as code tool (Proposed)
**Proposal:** Bicep (Azure-native, no state file). Alternative: Terraform. Awaiting Rifat's decision before Phase 1 infra work.

## ADR-007 — TypeScript pinned to 6.0.x (Accepted, 2026-12-14)
**Context:** TypeScript 7.0 (native port) is the latest release, but typescript-eslint 8.75 and eslint-config-next support only `<6.1`.
**Decision:** Pin TypeScript 6.0.3. Dependabot ignores TypeScript major bumps.
**Consequences:** Move to 7.x once typescript-eslint supports it (one-line change plus a lint/typecheck run).

## ADR-008 — Health checks written in-house (Accepted, 2026-12-14)
**Decision:** `/health/live` (process only) and `/health/ready` (Postgres `SELECT 1`, ClickHouse `SELECT 1`, Redis `PING`,
2 s timeout each, run in parallel) are a small NestJS controller and service, not `@nestjs/terminus`. Ready returns 503 when any
dependency is down; the response carries only `unavailable`/`timeout`, details go to the logs.
**Why:** About 60 lines of code against a sizeable dependency; full control of the response contract shared with the web app (`packages/contracts`).

## ADR-009 — Rate-limit counters in Redis via a custom throttler storage (Accepted, 2026-12-14)
**Decision:** `@nestjs/throttler` as a global guard (deny by default; routes opt out with `@SkipThrottle`, only `/health/live` today).
Counters live in Redis through a ~60-line storage using one atomic Lua script, instead of a third-party storage package.
**Fail open:** if Redis is unreachable the request is allowed and a warning is logged, so a cache outage does not take the API down.
**Consequences:** Limits hold across API replicas. Per-tenant and per-user limits are added with auth (Phase 1 Step 2).
Behind Azure Container Apps the client IP must come from the trusted proxy header (set `trustProxy` when deploying).

## ADR-010 — ESM for all Node packages; OpenTelemetry through sync loader hooks (Accepted, 2026-12-14)
**Context:** NestJS 12 ships as ESM only.
**Decision:** Every package is `"type": "module"` with NodeNext resolution. Telemetry starts in `otel.ts`, loaded with `node --import`
before the app, using `startNodeSdk` and import-in-the-middle's synchronous `module.registerHooks()` path (needs Node >= 24.11.1,
enforced in `engines`). It only starts when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Dev runs use `@swc-node/register` (keeps decorator metadata for Nest DI); tests use `unplugin-swc`.
**Consequences:** Fastify-level spans need `@fastify/otel` later (the contrib Fastify instrumentation was removed); HTTP, pg, ioredis and pino are covered now.

## ADR-011 — pnpm 12 supply-chain defaults (Accepted, 2026-12-14)
**Decision:** Exact versions only (`saveExact`); dependency install scripts are blocked unless allow-listed in `pnpm-workspace.yaml`
(`@swc/core` allowed; `protobufjs` and `msgpackr-extract` denied); package permission requests denied (`@clickhouse/client` skills);
pnpm's minimum-release-age policy stays on (`prettier` 3.10.3 and `vite` 8.4.3 excluded because they were pinned on release).
CI runs `pnpm install --frozen-lockfile` and `pnpm audit --audit-level high`; all GitHub Actions are pinned to commit SHAs.
