# PROGRESS — Multi-Cloud FinOps Intelligence SaaS

Fresh start: 2026-12-14
Current phase: **1 — Foundation**

## Phase status
| # | Phase | Status |
|---|---|---|
| 1 | Foundation | 🟡 In progress |
| 2 | Cloud connections & cost ingestion (FOCUS) | ⚪ Not started |
| 3 | Cost analytics & allocation | ⚪ Not started |
| 4 | Inventory & utilisation | ⚪ Not started |
| 5 | Recommendation engine (rules) | ⚪ Not started |
| 6 | AI layer | ⚪ Not started |
| 7 | Budgets, alerts & workflows | ⚪ Not started |
| 8 | SaaS hardening & go-live | ⚪ Not started |

## Phase 1 — Foundation checklist
- [ ] Decide IaC tool (Bicep vs Terraform) → DECISIONS.md
- [ ] Repo scaffold (layout per CLAUDE.md), .gitignore, .editorconfig, README
- [ ] docker compose: Postgres, ClickHouse, Redis, Service Bus emulator
- [ ] ASP.NET Core host + module skeletons + BuildingBlocks
- [ ] Architecture tests enforcing module boundaries
- [ ] Tenant model: tenants table, tenant resolution middleware, Postgres RLS
- [ ] Auth: OIDC (Entra ID), JWT validation in API, sign-in in Next.js
- [ ] RBAC: roles Owner / Admin / FinOps Analyst / Viewer, policy-based authorisation
- [ ] EF Core migrations (Postgres) + ClickHouse schema migrations
- [ ] Next.js app shell: layout, auth, tenant switcher, empty dashboard
- [ ] OpenTelemetry tracing/metrics/logs + health checks
- [ ] GitHub Actions CI: build, test, lint, container build
- [ ] Tenant-isolation integration test passing

**Exit criteria:** `docker compose up` + `dotnet run` + `npm run dev` give a signed-in user a tenant-scoped
empty dashboard; CI green; isolation test passes.

## Next up
- Start with the IaC decision and repo scaffold.

## Blockers / needs from Rifat
- Entra ID app registration details (tenant ID, client ID) for local auth. Placeholders are fine until then.

## Session log
- 2026-12-14: Project restarted from scratch. CLAUDE.md, PROGRESS.md and .env.example created.
