# PROGRESS — Multi-Cloud FinOps Intelligence SaaS

Fresh start: 2026-12-14
Current phase: **2 — Cloud connections & ingestion**

## Phase status
| # | Phase | Status |
|---|---|---|
| 1 | Foundation | ✅ Done (CI and Security green on GitHub, 2026-12-14) |
| 2 | Cloud connections & ingestion (FOCUS) | 🟡 In progress (dev mode, ADR-017) |
| 3 | Cost analytics & allocation | 🟡 Dashboard only (brought forward for the demo) |
| 4 | Inventory & utilisation | ⚪ Not started |
| 5 | Recommendation engine | 🟡 AWS scan and rules brought forward (ADR-023) |
| 6 | AI layer | ⚪ Not started |
| 7 | Budgets, alerts & workflows | ⚪ Not started |
| 8 | SaaS hardening & go-live | ⚪ Not started |

## Phase 1 — Foundation checklist

### Step 1: runnable skeleton (done; verified locally and on GitHub 2026-12-14)
- [x] pnpm + Turborepo monorepo, tsconfig/eslint/prettier shared config
- [x] `packages/config`: Zod-validated env loading
- [x] `packages/contracts`: first shared schemas (health)
- [x] `apps/api`: NestJS on Fastify, `/health/live` + `/health/ready` (Postgres, ClickHouse, Redis), helmet, rate limit, pino, OpenTelemetry
- [x] `apps/worker`: BullMQ worker shell with a heartbeat job
- [x] `apps/web`: Next.js app shell (layout, empty dashboard, API status), Tailwind 4 + shadcn/ui, nonce CSP
- [x] docker compose: Postgres, ClickHouse, Redis, Keycloak, Mailpit (all 5 healthy via `pnpm infra:up`)
- [~] GitHub Actions: lint, typecheck, test, build, CodeQL, gitleaks, Trivy; Dependabot (written and run locally; **not yet run on GitHub**, nothing pushed)
- [x] Vitest in every package: 32 tests (config 4, contracts 3, api 12, worker 5, web 8)

**Verified 2026-12-14 (without Docker):** `pnpm install --frozen-lockfile`, format, lint, typecheck, test, build all green;
`pnpm audit --audit-level high` passes. Built API: `/health/live` 200 with helmet headers; `/health/ready` 503 naming all three stores as down.
Web (prod build): 200 with per-request CSP nonce, dashboard shows "API degraded" and per-store status. API and worker dev scripts start.
**Verified with Docker (Docker 29.10.1):** `/health/ready` 200 (all three stores up); `finops_app` role has no superuser/BYPASSRLS;
worker heartbeat key written with TTL; Redis Lua rate limit gives 200,200,200,429,429 at limit 3 and is shared across API instances;
dashboard shows "API operational".

### Step 2: tenancy & access (done; verified locally and on GitHub 2026-12-14)
- [x] Drizzle schema: tenants, users, memberships (role enum), audit_log; Postgres RLS policies (ADR-012)
- [x] OIDC sign-in with Keycloak: web BFF with sealed Redis sessions; API JWT validation with jose (ADR-013)
- [x] RBAC guard (deny by default), roles Owner / Admin / FinOps Analyst / Engineer / Viewer (ADR-014)
- [x] Tenant switcher, create-your-first-organisation flow, members card
- [x] Audit log for writes, denied access and audit-log reads (append-only)
- [x] Tenant-isolation integration tests with Testcontainers: Postgres (12), API over HTTP (10), ClickHouse + Redis (5) (ADR-015)
- [x] Module boundaries enforced with dependency-cruiser; Playwright e2e (3); integration + e2e jobs in CI (ADR-016)

**Exit criteria:** `docker compose up` + `pnpm dev` give a signed-in user a tenant-scoped empty dashboard;
CI green including scans; isolation tests pass.
**Verified 2026-12-14 with Docker:** format, lint, `lint:deps`, typecheck, 104 unit tests (config 4, contracts 3, auth 20,
analytics 6, worker 5, web 28, api 38), build and `pnpm audit --audit-level high` green; 27 integration tests green;
Playwright (Edge) green against both the production builds and `pnpm dev`: alice signs in through Keycloak, sees Acme Corp as Owner,
switches to Globex as Viewer, choice survives reload, signs out at the IdP; bob sees only Globex; session cookie httpOnly/Lax and no
JWTs visible to page scripts. API returns 401 without a token. **GitHub (2026-12-14):** CI (build, integration, e2e) and Security (CodeQL, gitleaks, Trivy) green.

## Phase 2 — Cloud connections & ingestion checklist (dev mode: no real cloud resources, ADR-017)

### Step 1: cloud connections (done and verified locally 2026-12-14; not pushed)
- [x] `cloud_connections` table with RLS (members read, Owner/Admin write; tenant/provider/external ID immutable)
- [x] Provider configs with strict validation; per-connection random AWS external ID
- [x] Read-only onboarding templates: AWS CloudFormation, Azure Bicep, GCP gcloud + Terraform (tests fail on any write grant)
- [x] API: list / create / get / delete / onboarding, audited; web: list, add form, setup page with copy/download
**Verified:** format, lint, boundaries, typecheck, build, audit green; 135 unit tests; 35 integration tests (Postgres RLS 16, API over HTTP 14, ClickHouse + Redis 5); 5 Playwright tests (Edge, against `pnpm dev`).
- Fix: a sign-in that sat on the Keycloak page for more than 10 minutes failed with "sign-in attempt expired". The login flow now lives 30 minutes (matching Keycloak) and the callback restarts sign-in once if the flow is gone.

### Step 2: ingestion pipeline (done and verified locally 2026-12-15; not pushed) — ADR-020
- [x] ClickHouse `focus_line_items` (FOCUS columns, Decimal money) + `cost_daily` rebuilt per load; `fx_rates`
- [x] ClickHouse parses CSV itself (`input()`): AWS/Azure FOCUS exports and the GCP billing export mapped to FOCUS
- [x] Restatement-safe loads (new load id → rebuild rollup → drop older loads); reloading never double counts
- [x] ClickHouse row policies + separate `finops_reader` (API, read-only) and `finops_ingest` (worker) users (closes the ADR-015 follow-up)
- [x] Postgres `ingestion_runs` with RLS; `finops_worker` role limited to connections and runs; one active run per connection
- [x] Worker: BullMQ `ingestion` queue, plan every 6 h, retries ×3 with backoff, stuck-run recovery, raw file store (`.data/raw`), cache invalidation per tenant
- [x] ECB exchange rates daily (conversion happens at query time in Phase 3)
- [x] Deterministic sample source per provider (dev mode); runs and UI say "sample data"
- [x] API `POST /connections/:id/sync` (Owner/Admin, audited, 202/409/503) and `GET /connections/:id/runs`; web "Billing data" card with Sync now, last sync, run history, live refresh
**Verified:** format, lint, boundaries (188 modules), typecheck, build, audit green; 188 unit tests; 55 integration tests (ClickHouse 15, Postgres RLS 21, API over HTTP 19); 6 Playwright tests against `pnpm dev` (incl. Sync now → rows loaded). Running stack: health ready, worker synced 675 rows per AWS connection (3 months), restated reloads kept one load per month, rollup = line items; 8,330 ECB rates loaded.

**Live check and fixes (2026-12-16).** A hands-on check (three providers, double clicks, viewer and cross-tenant access, ClickHouse
and Redis outages, worker killed mid-sync, deletes) found and fixed:
- [x] Deleting a connection left its cost data and raw files → deletions are recorded by a Postgres trigger (`connection_purges`) and purged by the worker within 5 minutes
- [x] A sync kept loading data for a connection deleted mid-sync → it now discards the load and stops
- [x] A sync whose hand-off to the worker failed waited up to 6 h → recovery every 5 minutes
- [x] Runs stayed `running` when BullMQ gave up on a stalled job → marked failed straight away
- [x] Customers saw raw errors (`ECONNREFUSED`) → plain messages; detail in logs only
- [x] First plan and ECB download ran twice on an empty Redis → start-up run only for existing schedulers
- [x] Log floods during outages (≈2.4 lines/s in the worker, stack traces from web/ClickHouse clients) → one line per error per minute; causes included
- [x] ADR-020's reload window corrected (several seconds, not ~1 s); Phase 3 reads only the current load
**Verified:** format, lint, boundaries (195 modules), typecheck, build, audit green; 207 unit tests; 58 integration tests (Postgres 22, ClickHouse 17, API 19); 6 Playwright tests; each fix re-checked in the running app (purge removed all rows and files; deleted-mid-sync load discarded; planted lost run recovered in < 5 min; Redis outage 75 s → worker 10, API 4, web 0 log lines).
### Step 3: provider connectors (AWS S3/STS, Azure Blob, GCP BigQuery) with mocked SDKs; health checks with exact missing permissions
- [x] Short-lived customer credentials: AWS role + external ID (1 h, cached), Azure app via workload identity federation, GCP impersonation; nothing stored (ADR-021)
- [x] Billing files kept as delivered (gzip or plain); worker unzips while loading with 5 GB / 50 GB limits
- [x] AWS Data Exports reader: newest manifest per month, refuses double exports and paths outside the export, plain messages naming the missing role, bucket or permission
- [x] AWS SDK pinned at 3.1190.0 so the minimum-release-age rule needs no exceptions
- [x] Azure Cost Management export reader (Blob): one run per month (never adds month-to-date and last-month exports together), only FOCUS exports of the connection's own subscription, plain messages for consent, role, firewall, container and account problems. Tested with fakes and the real SDK client against a local HTTP server; not yet against real Azure
- [ ] GCP BigQuery reader with a bytes-billed cap
- [ ] Connection check job + API + **Check connection** checklist in the web app
- [x] AWS/Azure setup steps ask for CSV (gzip) instead of Parquet
- [x] `INGESTION_SOURCE=cloud` wired for AWS and Azure; development login mode for AWS; clients refuse every AWS call that is not a read (ADR-022)
- [x] Reads existing AWS Cost and Usage Reports (CSV) when there is no FOCUS export; tags not read from them yet
- [x] A sync that finds no bill files fails with a plain message and keeps the three-month backfill
- [x] First dashboard (Phase 3 brought forward for the demo): month totals, like-for-like change, cost per day, services, regions, accounts; `GET /costs/summary`
- [ ] MinIO/Azurite integration tests
**Verified 2026-12-31 against a real AWS account (read-only):** 1,163,284 rows for three months loaded in about 80 s; billed totals equal the
source files to the last decimal, in the line items and in the rollup. Found and fixed on the way: discount lines listed as separate
services, charges dated outside their month distorting the comparison, deleted connections' costs staying on the dashboard for minutes.
Format, lint, boundaries, typecheck, build, 282 unit and 62 integration tests green. The extended Playwright tests (sample mode) run in CI only.
### Brought forward from Phases 4 and 5: Well-Architected scan of AWS (ADR-023)
- [x] Read-only inventory of every region and the account (settings, 14 days of metrics, Cost Optimization Hub); sample account for dev and CI
- [x] `packages/recommendations`: 43 rules over the six pillars, savings from the real bill, each resource counted once
- [x] Worker: daily scan and Scan now, status rules (fixed only when everything needed was read), recovery of lost and stuck scans
- [x] `GET /recommendations`, `GET /recommendations/:id`, `POST /recommendations/scan`, `POST /recommendations/:id/status`; RLS, audit log
- [x] Recommendations page and detail page: pillars, evidence, steps, command to copy, accept / snooze / dismiss / done
- [x] Customer template: extra read-only policy (customers who set up earlier must update their stack)
- [x] Run on the real AWS account, read-only (2026-12-31): 1,468 resources, 17 regions, 28 findings, nothing unreadable. Root key, open and unused
  firewall rules, unencrypted disks, orphaned snapshots, GuardDuty, unused reservations and AWS's own suggestion match figures read from AWS separately
- [ ] The other findings (sign-in, access keys, backups, alarms, logs, buckets, images) still need a separate check against AWS
- [ ] Improvements noticed in that run, for Rifat to decide: priority should rise as a reservation's end gets close; small unused reservations are
  rated high and share one title; a scan shows its start time as its finish time; images made by a backup policy should point to its retention
**Verified 2026-12-31 with the sample account:** format, lint, boundaries, typecheck, build; 373 unit, 71 integration and 7 Playwright tests. The
browser tests found two problems, both fixed: the detail page crashed in the production build, and an older test clicked an
ambiguous link since the dashboard was added.
- [ ] Azure and Google Cloud scans; Kubernetes node pools; commitment purchase suggestions beyond AWS's own
### Step 4: real-cloud check against sandbox accounts (only with Rifat's yes per action)

## Next up
- **Launch plan** (`docs/launch-plan.md`), step 1 (customers connect their own AWS account, ADR-024): code done and tested 2026-12-31:
  "Open AWS" link, template with automatic cost export, connection check, one connection per account. The check also passed
  read-only on the real account (login mode). **Waiting for Rifat:** a new, empty AWS account for CloudOpt and a second one to play the
  customer. Then, each with Rifat's yes: deploy `infra/aws/cloudopt-platform.yaml` and
  `infra/aws/public-template-bucket.yaml`, upload the template, connect the test account.
- 2026-12-31, reported by Rifat and fixed: recommendations did not say which resources and account they were about. The list now names the
  resources, account, account number and region; the details add type, ID, ARN and the server a disk or backup belongs to.
- Before the pilot: detect a member account whose costs already come in through its management account.
- Phase 2 Step 3, continued: GCP reader, connection check, tags from Cost and Usage Reports, emulator tests.

## Open decisions
- IaC tool: Bicep proposed, awaiting Rifat's confirmation (not needed until infra work).
- Self sign-up and password security in local Keycloak (ADR-019 "proposed" list): waiting for Rifat's OK.
- Tenancy: shared databases recorded as ADR-018; revisit only if a customer or regulation requires a dedicated database.

## Blockers / needs from Rifat
- Product name: the web shell says **"CloudOpt"** (from the folder name); README/repo say "FinOps Platform". Which one? Entra ID app registration only needed when moving off local Keycloak.

## Known issues / notes
- Repo moved from `F:\Hashterisk Projects\CloudOptSAAS` (exFAT: no symlinks, pnpm cannot install) to **`E:\Hashterisk Projects\CloudOptSAAS`** (NTFS). The F: copy is stale; delete it when convenient.
- Local Node is 24.14.1; current Node 24 LTS is 24.24.0. jsdom is pinned to 29.1.1 because 30+ needs Node >= 24.15. Upgrade Node, then bump jsdom.
- `pnpm audit`: 4 moderate advisories (glob/minimatch) via OTel GCP resource detector → gaxios → rimraf; not reachable from our code. CI gates on high+.
- ESLint 9 is end-of-life, so we use ESLint 10.17.
- Container image scanning (Trivy image mode) arrives with the Dockerfiles.
- `.claude/launch.json` (local preview config) is not committed.
- Keycloak dev users `alice` / `bob` share `KC_DEV_USER_PASSWORD` from `.env`. After changing it (or the client secret), recreate the
  container: `docker compose --env-file .env -f deploy/docker-compose.yml up -d --force-recreate keycloak`.
- CI e2e does not upload Playwright traces yet (needs a SHA-pinned `actions/upload-artifact`); it prints server logs on failure.
- Invitations, member management and API keys are not built yet (Phase 1 scope was sign-in, RBAC, switcher, audit).
- After pulling schema changes, run `pnpm db:migrate`. Don't run `pnpm build` while `pnpm dev` is running (the API restarts in a loop).
- Ingestion in dev loads **generated sample data** (`INGESTION_SOURCE=sample`). Demo with a real AWS account: set `INGESTION_SOURCE=cloud`, `AWS_ACCESS_MODE=login` and `AWS_PROFILE`, sign in with `aws login --profile <name>`, restart `pnpm dev`. Raw files (real bills in cloud mode) go to `.data/raw` (gitignored). The Playwright sync test needs sample mode.
- Docker Desktop's `docker-vmm` engine never became ready on this PC (2026-12-31); switched to the WSL2 engine, so local data was recreated.
- After pulling: `pnpm db:migrate && pnpm db:seed && pnpm analytics:migrate` (creates the `finops_worker` login and the ClickHouse reader/ingest users from `.env`).
- During a restated reload, a query can for several seconds see a month without its rollup or with two loads (no ClickHouse transactions; ADR-020). Phase 3 cost queries must read only the current load.
- `fx_rates` keeps duplicate rows until ClickHouse merges them; read it with `FINAL`.
- Docker Desktop was wiped on 2026-12-15 (~23:09 Dhaka, cause unknown); local data was recreated with migrate + seed.
- Self sign-up is off in local Keycloak (`registrationAllowed: false`); only the seeded users can sign in.

## Session log
- 2026-12-31: Well-Architected scan of AWS accounts with 43 rules, and the Recommendations page. ADR-023.
- 2026-12-31: The app works end to end with a real AWS account, read-only: cloud mode, Cost and Usage Report reader, dashboard with real figures. ADR-022.
- 2026-12-27: Phase 2 Step 3: Azure Cost Management export reader built with mocked tests (no real cloud). ADR-021 extended.
- 2026-12-18: Pushed 21 commits (Rifat's OK). New rule from Rifat: push to GitHub and update the docs (repo + Obsidian) after every piece of work (CLAUDE.md §8).
- 2026-12-17: Phase 2 Step 3 started: short-lived customer credentials, AWS Data Exports reader, AWS SDK pinned to meet the release-age rule. ADR-021.
- 2026-12-16: Live check of Phase 2 Step 2 found 7 problems (data left after deleting a connection, syncs continuing after delete, lost runs waiting 6 h, stalled runs stuck, raw errors shown, double start-up runs, log floods); all fixed with regression tests and re-checked in the running app.
- 2026-12-15: Phase 2 Step 2 (ingestion pipeline) built and verified locally: FOCUS tables, row policies with reader/ingest users, worker role, sample source, BullMQ sync + schedules, ECB rates, sync API and UI. ADR-020.
- 2026-12-14: Explained cloud access (identifiers only, customer-run read-only templates, short-lived tokens), tenancy, Keycloak and ClickHouse; wrote `docs/architecture.md`, ADR-018 (shared databases) and ADR-019 (identity rules); added guardrails to CLAUDE.md. Fixed slow first sign-in failing as "expired".
- 2026-12-14: Project restarted from scratch. Initial CLAUDE.md, PROGRESS.md, .env.example pushed.
- 2026-12-14: Master prompt rewritten. Stack moved from .NET + Azure Service Bus to TypeScript (Next.js, NestJS/Fastify) + BullMQ on Redis for speed and simplicity; full feature scope written out; performance budget and security-by-default sections added.
- 2026-12-14: Pushed Phase 1 (19 commits); CI and Security green on GitHub. Phase 2 started in dev mode (ADR-017). Step 1 (cloud connections: RLS table, read-only onboarding templates, API, web pages) built and verified locally.
- 2026-12-14: Phase 1 Step 2 (tenancy & access) built: db (RLS), auth (RBAC + jose), Keycloak realm, API identity/tenancy/audit modules with deny-by-default guards, web OIDC BFF with tenant switcher, analytics isolation (ClickHouse + Redis), dependency-cruiser, CI integration + e2e jobs. ADR-012…016 added.
- 2026-12-14: Phase 1 Step 1 skeleton built on E: (moved off exFAT F:): monorepo, config/contracts packages, API (health, helmet, Redis rate limit, pino, OTel), worker (BullMQ heartbeat), web (Next 16 shell, nonce CSP, API status), docker compose, CI + security workflows. All checks green locally; Docker run pending. ADR-007…011 added.
