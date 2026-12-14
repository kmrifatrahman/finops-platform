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

### Step 1: runnable skeleton (code done 2026-12-14; Docker run pending)
- [x] pnpm + Turborepo monorepo, tsconfig/eslint/prettier shared config
- [x] `packages/config`: Zod-validated env loading
- [x] `packages/contracts`: first shared schemas (health)
- [x] `apps/api`: NestJS on Fastify, `/health/live` + `/health/ready` (Postgres, ClickHouse, Redis), helmet, rate limit, pino, OpenTelemetry
- [x] `apps/worker`: BullMQ worker shell with a heartbeat job
- [x] `apps/web`: Next.js app shell (layout, empty dashboard, API status), Tailwind 4 + shadcn/ui, nonce CSP
- [~] docker compose: Postgres, ClickHouse, Redis, Keycloak, Mailpit (written; **not yet run**, Docker not installed)
- [~] GitHub Actions: lint, typecheck, test, build, CodeQL, gitleaks, Trivy; Dependabot (written and run locally; **not yet run on GitHub**, nothing pushed)
- [x] Vitest in every package: 32 tests (config 4, contracts 3, api 12, worker 5, web 8)

**Verified 2026-12-14 (without Docker):** `pnpm install --frozen-lockfile`, format, lint, typecheck, test, build all green;
`pnpm audit --audit-level high` passes. Built API: `/health/live` 200 with helmet headers; `/health/ready` 503 naming all three stores as down.
Web (prod build): 200 with per-request CSP nonce, dashboard shows "API degraded" and per-store status. API and worker dev scripts start.
**Still to verify:** `pnpm infra:up`, `/health/ready` 200, worker heartbeat in Redis, rate limit via the Redis Lua script, dashboard "API operational".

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
- Install Docker Desktop (Rifat), then finish Step 1 verification: `pnpm infra:up`, health ready 200, heartbeat key, rate limit, dashboard green.
- Push to GitHub (after Rifat's OK) and get CI + Security workflows green.
- Then Step 2: tenancy & access.

## Open decisions
- IaC tool: Bicep proposed, awaiting Rifat's confirmation (not needed until infra work).

## Blockers / needs from Rifat
- **Docker Desktop is not installed**, so docker compose and the ready-state checks can't run yet.
- **OK to push** the Step 1 commits to `origin` (github.com/kmrifatrahman/finops-platform).
- Product name: the web shell says **"CloudOpt"** (from the folder name); README/repo say "FinOps Platform". Which one? Entra ID app registration only needed when moving off local Keycloak.

## Known issues / notes
- Repo moved from `F:\Hashterisk Projects\CloudOptSAAS` (exFAT: no symlinks, pnpm cannot install) to **`E:\Hashterisk Projects\CloudOptSAAS`** (NTFS). The F: copy is stale; delete it when convenient.
- Local Node is 24.14.1; current Node 24 LTS is 24.24.0. jsdom is pinned to 29.1.1 because 30+ needs Node >= 24.15. Upgrade Node, then bump jsdom.
- `pnpm audit`: 4 moderate advisories (glob/minimatch) via OTel GCP resource detector → gaxios → rimraf; not reachable from our code. CI gates on high+.
- ESLint 9 is end-of-life, so we use ESLint 10.17.
- Container image scanning (Trivy image mode) arrives with the Dockerfiles.
- `.claude/launch.json` (local preview config) is not committed.

## Session log
- 2026-12-14: Project restarted from scratch. Initial CLAUDE.md, PROGRESS.md, .env.example pushed.
- 2026-12-14: Master prompt rewritten. Stack moved from .NET + Azure Service Bus to TypeScript (Next.js, NestJS/Fastify) + BullMQ on Redis for speed and simplicity; full feature scope written out; performance budget and security-by-default sections added.
- 2026-12-14: Phase 1 Step 1 skeleton built on E: (moved off exFAT F:): monorepo, config/contracts packages, API (health, helmet, Redis rate limit, pino, OTel), worker (BullMQ heartbeat), web (Next 16 shell, nonce CSP, API status), docker compose, CI + security workflows. All checks green locally; Docker run pending. ADR-007…011 added.
