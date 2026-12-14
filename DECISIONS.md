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
