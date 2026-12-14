# PROGRESS — Multi-Cloud FinOps Intelligence SaaS

Fresh start: 2026-12-14
Current phase: **1 — Foundation**

## Phase status
| # | Phase | Status |
|---|---|---|
| 1 | Foundation | 🟡 In progress |
| 2 | Cloud connections & ingestion (FOCUS) | ⚪ Not started |
| 3 | Cost analytics & allocation | ⚪ Not started |
| 4 | Inventory & utilisation | ⚪ Not started |
| 5 | Recommendation engine | ⚪ Not started |
| 6 | AI layer | ⚪ Not started |
| 7 | Budgets, alerts & workflows | ⚪ Not started |
| 8 | SaaS hardening & go-live | ⚪ Not started |

## Phase 1 — Foundation checklist

### Step 1: runnable skeleton (next push)
- [ ] pnpm + Turborepo monorepo, tsconfig/eslint/prettier shared config
- [ ] `packages/config`: Zod-validated env loading
- [ ] `packages/contracts`: first shared schemas
- [ ] `apps/api`: NestJS on Fastify, `/health/live` + `/health/ready` (Postgres, ClickHouse, Redis), helmet, rate limit, pino, OpenTelemetry
- [ ] `apps/worker`: BullMQ worker shell with a heartbeat job
- [ ] `apps/web`: Next.js app shell (layout, empty dashboard, API status)
- [ ] docker compose: Postgres, ClickHouse, Redis, Keycloak, Mailpit
- [ ] GitHub Actions: lint, typecheck, test, build, CodeQL, gitleaks, Trivy; Dependabot

### Step 2: tenancy & access
- [ ] Drizzle schema: tenants, users, memberships, roles, audit_log; Postgres RLS policies
- [ ] OIDC sign-in with Keycloak (web cookie session, API JWT validation)
- [ ] RBAC guard (deny by default), roles Owner / Admin / FinOps Analyst / Engineer / Viewer
- [ ] Tenant switcher in the web app
- [ ] Audit log for writes
- [ ] Tenant-isolation integration tests (Postgres, ClickHouse, Redis) with Testcontainers

**Exit criteria:** `docker compose up` + `pnpm dev` give a signed-in user a tenant-scoped empty dashboard;
CI green including scans; isolation tests pass.

## Next up
- Step 1: runnable skeleton.

## Open decisions
- IaC tool: Bicep proposed, awaiting Rifat's confirmation (not needed until infra work).

## Blockers / needs from Rifat
- None for Step 1. Entra ID app registration only needed when moving off local Keycloak.

## Session log
- 2026-12-14: Project restarted from scratch. Initial CLAUDE.md, PROGRESS.md, .env.example pushed.
- 2026-12-14: Master prompt rewritten. Stack moved from .NET + Azure Service Bus to TypeScript (Next.js, NestJS/Fastify) + BullMQ on Redis for speed and simplicity; full feature scope written out; performance budget and security-by-default sections added.
