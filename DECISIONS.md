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

## ADR-012 — Tenant isolation in Postgres with RLS, ENABLE not FORCE (Accepted, 2026-12-14)
**Decision:** Every tenant table has Row-Level Security policies keyed on transaction-local settings `app.user_id` and
`app.tenant_id`, set by `withContext()` (`set_config(..., true)`, so nothing leaks between pooled connections). The API connects
as `finops_app` (NOLOGIN in migrations, LOGIN in compose; no superuser, no BYPASSRLS) with SELECT on tenant tables and
SELECT + INSERT on `audit_log` only. RLS is **ENABLEd, not FORCEd**: tables are owned by the migration role, so a few
`SECURITY DEFINER` functions owned by it (`app.current_role_in`, `app.resolve_oidc_user`, `app.create_tenant`) can do the
privileged steps without the app role ever holding INSERT on `tenants`/`memberships`. `app.current_role_in` also avoids
policy recursion on `memberships`. `audit_log` is append-only by triggers (UPDATE/DELETE/TRUNCATE raise 42501, even for owners);
only Owner/Admin can read their tenant's log.
**Consequences:** New tenant tables must add a policy and a grant in a migration; an integration test per table proves isolation.
Writes beyond tenant creation will get narrow grants or definer functions as features need them.

## ADR-013 — OIDC: jose in the API, openid-client + Redis sessions in the web app (Accepted, 2026-12-14)
**Decision:** The API verifies bearer access tokens with **jose 6.3.1**: issuer, audience (`finops-api`, added by a Keycloak
audience mapper), expiry, asymmetric algorithms only, keys from the JWKS found through discovery (issuer must match).
The web app is a confidential client using **openid-client 6.9.1** (authorization code + PKCE S256, state, nonce) and acts as a
backend-for-frontend: tokens stay on the server in a Redis session sealed with AES-256-GCM (HKDF key from `SESSION_SECRET`,
storage key bound as associated data). The browser holds only a random session id in an httpOnly, SameSite=Lax cookie
(`__Host-` prefixed and Secure on https), rotated at every sign-in. API calls are made server-side with bearer + `X-Tenant-Id`.
Sign-out is POST + same-origin and ends the IdP session (RP-initiated logout). Plain-http issuers are accepted only on loopback.
**Why:** No tokens reachable from page scripts; server-side revocation; works with Keycloak locally and Entra ID / any OIDC IdP later.
**Consequences:** Users are created on first sign-in (`issuer + subject`), cached 5 minutes in the API. Server actions rely on
Next.js's built-in Origin check for CSRF; route handlers that change state check Origin themselves.

## ADR-014 — Deny-by-default access policies, audit semantics and two-phase rate limiting (Accepted, 2026-12-14)
**Decision:** Every route declares exactly one policy: `@Public()`, `@UserScoped()` or `@RequirePermission(p)`. Global guards run
AuthGuard → per-user/IP throttle → TenantAccessGuard (valid `X-Tenant-Id`, membership, role grants `p`) → per-tenant throttle.
A route with no policy is refused. Non-members and members lacking the permission get the same 403. Every non-GET route carries
`@Audited`; reading the audit log is audited too. A unit test walks all controllers and fails if a route breaks these rules.
Refused tenant access is audited **inside the tenant** if the caller is a member, otherwise as a user-level entry (`tenant_id` NULL),
so outsiders can never write into a tenant's log. Writes audit in the same transaction as the change where the service owns it.
The RBAC matrix (`packages/auth`) is a strict ladder Viewer < Engineer < FinOps Analyst < Admin < Owner.
**Amends ADR-009:** rate limits are now per user (or IP when anonymous) and per verified tenant (`RATE_LIMIT_TENANT_MAX`).

## ADR-015 — Tenant isolation in ClickHouse and Redis (Accepted, 2026-12-14)
**Decision:** All ClickHouse reads go through `packages/analytics` `buildTenantQuery`: tables, dimensions and measures come from an
allow-list, every value is a bound parameter, the first predicate is always `tenant_id = {tenant_id:UUID}`, and row counts are capped.
`tenant_id` leads every sort key. Redis tenant data lives under `t:{tenantId}:` (UUID-validated) through `TenantCache`, which
invalidates a tenant by bumping a per-tenant version. Testcontainers tests prove tenant A cannot read B in both stores.
**Follow-up (Phase 2):** add ClickHouse row policies on `getSetting('SQL_tenant_id')` for a dedicated app user, as defence in depth
like Postgres RLS; the first analytics table (`cost_daily`, FOCUS column names) gets its ingestion pipeline then.

## ADR-016 — Test and architecture tooling: Testcontainers, Playwright, dependency-cruiser (Accepted, 2026-12-14)
**Decision:** **Testcontainers 12.2.2** for integration tests against real Postgres 17, ClickHouse and Redis (same images as compose);
**Playwright 1.66.0** for end-to-end tests (system Edge locally, so no browser download; Chromium in CI);
**dependency-cruiser 18.9.1** enforces module boundaries (API modules only via `index.ts`, shared infra never imports modules,
packages never import apps, browser code never imports `apps/web/lib/server`, no cycles). All three run in CI.
Also added with this step: drizzle-orm 0.45.4, drizzle-kit 0.31.11, pg 8.23.1 (ADR-005 stack), ioredis and @clickhouse/client
in the packages that need them.

## ADR-017 — Phase 2 in development mode: no platform identities, local raw-file store, ECB rates (Accepted, 2026-12-14)
**Context:** We are in development, not production (Rifat, 2026-12-14). Phase 2 needs ways to reach customer clouds, store raw
billing files and convert currencies.
**Decision:**
- **Platform identity:** none is created in AWS, Azure or GCP during development. `AWS_PLATFORM_ROLE_ARN`,
  `AZURE_PLATFORM_CLIENT_ID` and `GCP_PLATFORM_SERVICE_ACCOUNT` stay empty; onboarding templates then use placeholders and the UI
  warns they are for review only. Connectors use each SDK's standard credential chain so a developer can test against a sandbox
  with their own credentials. Target design for go-live (Phase 8, needs Rifat's yes per resource): Azure managed identity as the
  root; multi-tenant Entra app (Azure), OIDC federation into one platform AWS role that assumes customer roles with the
  per-connection external ID (AWS), workload identity pool trusting the managed identity (GCP).
- **Raw billing files:** local disk behind a small storage interface in development; Azure Blob Storage implementation at go-live.
  No emulator container added.
- **Exchange rates:** European Central Bank daily reference rates, cached locally; tests use fixed rates and never call the ECB.
- **Connections hold identifiers only.** Each AWS connection gets a random 48-hex-character external ID (confused-deputy
  protection); templates grant read-only access only, enforced by unit tests; strict input formats because values are written
  into CloudFormation, Bicep, Terraform and shell scripts. GCP ingestion reads the standard detailed usage cost export table and
  maps it to FOCUS in our SQL (AWS and Azure use their native FOCUS exports).

## ADR-018 — Shared databases for all tenants; a dedicated database only as a later premium option (Accepted, 2026-12-14)
**Context:** CloudOpt will be sold as self-service subscriptions. Rifat asked whether a separate database per customer would make
customer data easier to trace and keep apart.
**Decision:** Keep one shared Postgres and one shared ClickHouse with `tenant_id` on every row, isolated by Postgres RLS
(ADR-012), the ClickHouse tenant query builder plus row policies (ADR-015) and tenant-prefixed Redis keys. One customer's data is
found, exported or deleted with one `tenant_id` filter; deleting a tenant cascades.
**Why:** instant, cheap sign-up; one migration run instead of N; admin console, billing and usage reports query all tenants at
once; cost does not grow per customer. Isolation is enforced by the database and covered by integration tests.
**Later:** if a customer contract, regulation or data-residency rule requires physical separation, offer a dedicated database
as a premium plan. All data access goes through one per-request context (`withContext`, the analytics query builder), so it can
be routed per tenant without changing modules. That would need its own ADR.

## ADR-019 — Identity rules: UUID user IDs, the identity provider owns passwords, login flow outlives the IdP page (Accepted, 2026-12-14)
**Decision:**
- Users are keyed by a random UUID linked to the IdP's issuer + subject. The email is an attribute (display, notifications,
  invitations), never the ID, because emails change, production will have several IdPs, and the append-only audit log needs a
  stable ID. An email is trusted only when the IdP marks it verified (needed before Google/Microsoft sign-in is added).
- Sign-in identifier is the email; Keycloak "email as username" when self sign-up is turned on.
- Passwords, reset, verification, lockout and MFA are configured in the IdP, never implemented in CloudOpt.
- The web app's pending-login record (PKCE verifier, state, nonce) lives **30 minutes**, matching Keycloak's login-page
  lifespan (`accessCodeLifespanLogin`). If it is missing at the callback, the app restarts sign-in once (silent thanks to the IdP
  session) and only then shows "sign-in attempt expired". Found because a slow first sign-in failed with a 10-minute lifetime.
**Proposed, waiting for Rifat's OK (local Keycloak, ASVS L2):** self sign-up with email verification; reset links single-use,
15 minutes, same response whether or not the account exists, all sessions ended after reset; passwords at least 12 characters,
64+ allowed, no composition rules or forced expiry, not the email, last 5 not reused, common/breached-password list; temporary
lockout after 5 failures with growing wait; TOTP two-factor for everyone, required for Owners and Admins; back-channel logout so
the web session ends when the IdP session does.

## ADR-020 — Ingestion pipeline: ClickHouse parses files, load-id restatements, reader/ingest users, sample source (Accepted, 2026-12-15)
**Context:** Phase 2 Step 2 needs billing files from three providers in one FOCUS table, safe re-loading of restated bills,
database-level tenant isolation in ClickHouse (ADR-015 follow-up) and data to work with before any real cloud is connected
(ADR-017).
**Decision:**
- **Parsing in ClickHouse.** Files are streamed to `INSERT … SELECT … FROM input() FORMAT CSVWithNames`; the column mapping to
  FOCUS is SQL in `packages/analytics/src/ingest.ts` (AWS and Azure FOCUS exports; the flattened GCP billing export). No Node
  parsing library. Money is `Decimal(28,10)`; a malformed cost fails the load instead of becoming 0. `provider_name` holds our
  code (`aws`/`azure`/`gcp`). Results are read as strings (`toString`) so money keeps its precision.
- **Restatements.** Every load of a slice (tenant, connection, billing month) gets a new `load_id`: insert the new rows, rebuild
  that slice of `cost_daily`, then delete older loads. DELETEs only run when there is older data (each is a synchronous mutation).
  Limits: no transactions, and each DELETE is a synchronous mutation (measured 4–8 s locally), so for several seconds during a
  reload a query can see the slice without its rollup or with two line-item loads. **Phase 3 fix:** cost queries read only the
  current load of each slice (a small "current loads" record written at finalise), which makes the switch atomic for readers.
- **Which months.** First sync: three months; later: current and previous month (where providers restate). Every 6 hours
  (`INGESTION_INTERVAL_HOURS`) plus "Sync now"; the worker also plans once at start-up.
- **ClickHouse users.** `finops_reader` (API): read-only (`readonly=2`), row policies on `focus_line_items` and `cost_daily`
  require the `SQL_tenant_id` query setting, so a query without a tenant fails instead of returning every tenant.
  `finops_ingest` (worker): insert/delete on ingestion tables only. Roles in migrations; users and passwords from `.env` via
  `pnpm analytics:migrate` locally and in CI, from infrastructure elsewhere. The admin user is for migrations only.
- **Postgres.** `ingestion_runs` (RLS: members read; Owners/Admins request manual runs; one queued/running run per connection by
  a partial unique index). New `finops_worker` role: cross-tenant by nature, so its policies are not tenant-scoped, but it may
  only read connections, update their sync columns, and create/update runs; no access to users, memberships, tenants or audit.
- **Queue.** BullMQ `ingestion` queue; job id = run id, so re-adding never duplicates. 3 attempts with exponential backoff; the
  last failure marks the run and the connection as failed. A maintenance job every 5 minutes abandons runs stuck `running` for 2 h
  and re-enqueues runs left `queued` (e.g. the API recorded the run but Redis was down: the API answers 503 and the run starts
  within minutes). BullMQ runs a newly created interval scheduler at once but an existing one only after its interval, so the
  extra start-up run is added only for schedulers that already existed.
- **Messages.** Customers see the source's own plain message (`BillingSourceError`, for things they can fix, such as a missing
  permission) or a generic "temporary problem on our side"; technical detail (e.g. `ECONNREFUSED`) goes to our logs only.
  Repeating client errors (Redis, ClickHouse or a database down) are logged once, then once a minute with a count, in the
  worker, API and web (shared `throttledErrorLog` in `@finops/config`; the ClickHouse client's own console logger is replaced by
  one structured line). Logged errors include their `cause` chain, since Drizzle hides the database's reason in it.
- **Abandoned jobs.** When the worker dies mid-job repeatedly, BullMQ fails the job as "stalled" without running our code; the
  worker's `failed` handler then marks the run failed, so it never stays `running` until the 2-hour stale check.
- **Deleting a connection** (or its tenant) records it in `connection_purges` via a Postgres trigger; the maintenance job removes
  its ClickHouse rows and raw files, clears the tenant cache and marks the purge done. Purges need this positive record, never
  "not found in Postgres", so a visibility bug cannot wipe live data. A sync checks the connection still exists before making a
  load current and stops quietly if it was deleted; anything that slips through is removed by the purge.
- **Raw files** are written to `RAW_STORE_DIR` (local disk, `.data/raw`) before loading, at
  `tenants/{tenant}/connections/{connection}/{YYYY-MM}/{load}/{file}`; the loader reads the stored copy.
- **Sample source** (`INGESTION_SOURCE=sample`): deterministic generated files per provider (AWS USD, Azure EUR, GCP USD with
  credits), the connection's own account ids, days up to yesterday. Runs record `source = sample` and the UI says so. `cloud`
  arrives with the connectors in Step 3.
- **Exchange rates:** ECB reference rates (public CSV) into `fx_rates` daily, ~13 months on first run. The table is a
  ReplacingMergeTree and the daily refresh reloads the last week, so readers use `FINAL` (or `argMax`) to see one rate per day. Rows keep their billing
  currency; conversion to the organisation's currency happens at query time (Phase 3).

## ADR-021 — Real billing readers: cloud SDKs, short-lived customer credentials, emulator tests (Accepted, 2026-12-17)
**Context:** Phase 2 Step 3 replaces the sample source with readers for the customers' real billing exports, without touching
any real cloud until Step 4 (each real action needs Rifat's yes).
**Decision:**
- **SDKs (pinned):** `@aws-sdk/client-s3` and `@aws-sdk/client-sts` 3.1190.0 (the newest release old enough for our
  minimum-release-age rule; no exceptions added to `pnpm-workspace.yaml`), `@azure/storage-blob` 12.34.0, `@azure/identity`
  4.14.1, `@google-cloud/bigquery` 9.7.2, `google-auth-library` 11.4.1 — the providers' official clients, in `@finops/connectors`
  only (the worker uses them; the API never calls customer clouds).
- **Credentials, never stored:** AWS assumes the customer's read-only role with the connection's external ID for one hour
  (session name `cloudopt-<connection>` so the customer's CloudTrail shows which connection read what), cached until 5 minutes
  before expiry. Azure signs in to the customer's tenant as the multi-tenant platform app with a managed-identity token as its
  assertion (no client secret). GCP impersonates the platform service account for one hour. Without platform identities
  (development, ADR-017) each SDK's standard chain is used, i.e. the developer's own sandbox login.
- **Files as delivered:** readers return the provider's bytes unchanged (`compression: 'gzip' | 'none'`), so the raw copy is
  exactly what the customer's cloud wrote; the worker unzips while loading with Node's `zlib` (no new dependency). Limits:
  5 GB per delivered file and 50 GB unzipped (a "zip bomb" fails the sync with a plain message).
- **CSV, not Parquet:** the loader reads CSV, so the AWS and Azure templates ask for gzipped CSV exports; a Parquet export is
  refused with a message telling the customer which setting to change. Parquet support can come later if file sizes need it.
- **AWS reading:** the newest manifest for the billing month decides which data files are current (a restated month never
  mixes old and new files); several exports under one prefix are refused (costs would be counted twice); a manifest may only
  point inside the connection's own bucket and prefix. AWS errors that the customer can fix (role not assumable, missing
  `s3:ListBucket` or `s3:GetObject`, bucket missing or in another region) become messages naming the role, bucket or permission;
  anything else is treated as our own temporary problem and retried.
- **Azure reading (2026-12-27):** each export run holds the whole month so far, in
  `{directory}/{export}/{YYYYMMDD-YYYYMMDD}/{run id}/` with a `manifest.json`. Exactly one run per month is read: the one that
  reaches furthest into the month, then the latest submitted. So month-to-date and last-month exports can share a directory
  (unlike AWS, where two exports are refused), and a later export of a few days never replaces a full month. Only FOCUS exports
  whose scope is the connection's own subscription count; billing-account and resource-group exports are refused, because their
  costs would be counted twice or incomplete. A file listed in the manifest but missing is retried (run still being written).
  Missing consent, role, container or account and a blocking firewall become plain messages.
  Not stated in Microsoft's documentation, so to confirm in Step 4: `blobName` is relative to the container, the manifest type
  for FOCUS is `FocusCost`, and the scope part of `resourceId`. If one differs, the sync fails with a message or finds no
  files; it does not load wrong costs.

## ADR-022 — Cloud mode in development: existing AWS cost reports, a personal login, reads only (Accepted, 2026-12-31)
**Context:** Rifat asked for a demo that works with a real AWS account without changing anything in it. That account has a Cost and
Usage Report (CUR) but no FOCUS export and no CloudOpt role, and creating either would be a change.
**Decision:**
- **CUR as a fallback:** the AWS reader prefers a FOCUS export and otherwise reads a CUR (CSV). Billed cost is the unblended cost;
  effective cost follows AWS's amortisation rules for reservations and savings plans; list cost is the public on-demand cost.
  Tags are not read yet. Lines without a product name (discounts, tax) get the name AWS prints on that product's usage lines.
- **`AWS_ACCESS_MODE=login`** uses the developer's own AWS login instead of a customer role. It is refused in production, and the
  login's account must be the connection's account, so one account's bills cannot be loaded under another's name.
- **Read-only guard:** every AWS client refuses, before sending, any operation other than AssumeRole, GetCallerIdentity,
  ListObjectsV2 and GetObject. So even a login with write permissions cannot change anything through the app.
- **No files is a failure:** a sync that finds no bill files ends with a plain message and keeps the first three-month backfill.
- **Dashboard figures:** months follow the billing period, never the charge date. A charge dated outside its billing month counts
  on that month's first day, so the days add up to the month. An unfinished month is compared with the same days of the month
  before, without its newest day. Currencies are shown separately, never added up.
**Consequences:** the first customers with a CUR need no new export. `GET /costs/summary` still reads all rows of the rollup, so
the several-second reload window of ADR-020 applies until the Phase 3 queries read only the current load.

## ADR-023 — Well-Architected scan of AWS accounts with fixed rules (Accepted, 2026-12-31)
**Context:** Rifat asked for the app to scan for cost savings and to improve architecture and security along the AWS Well-Architected
Framework, and chose the full version: every region, all six pillars, a Recommendations page. This brings part of Phase 5 forward and
widens the scope from cost-related security to security in general.
**Decision:**
- **CloudOpt recommends, people act.** The app has no way to change an account: the AWS clients refuse every operation that is not on
  a list of reads (ADR-022), and commands on the page are text to copy.
- **Three separate parts:** `connectors` reads an inventory, `packages/recommendations` (new; pure functions, no I/O) applies 43 rules, the
  worker stores the result. Same inventory and bill give the same findings. No AI is involved.
- **What is read:** settings of servers, disks, snapshots, images, addresses, gateways, load balancers, security groups, databases,
  functions, log groups, buckets, users, trails and budgets; 14 days of CPU and similar metrics; and AWS's own suggestions from Cost
  Optimization Hub. Never file, database, log or secret contents. The customer template gets one more read-only policy for this, so
  **customers who set up earlier must update their stack**; until then the scan reports what it could not read. CloudWatch charges the
  customer a small amount for reading metrics (about $0.01 per 1,000 metrics requested).
- **New dependencies:** 13 more `@aws-sdk/client-*` packages at the already used version 3.1190.0, in `connectors` only.
- **Savings come from the bill**, not a price list: what the resource cost in the last 30 complete days. Server hours covered by a
  reservation or savings plan are not counted as a saving, because the commitment is paid either way. A resource with several
  suggestions counts once in the total, with its largest saving. Snapshot savings are upper limits, and say so.
- **Nothing is claimed that was not checked:** a region or area that could not be read is shown on the page, and rules that needed it
  never mark earlier findings as fixed.
- **Statuses:** open, accepted, snoozed, dismissed, done, fixed. Only a scan sets "fixed". "Done" but still found, a snooze that ends, or
  a new affected resource on a dismissed or snoozed item reopens it. People may change only the status (database column grant), and
  Viewers nothing.
- **When:** once a day per AWS connection that has synced, and on **Scan now** (Owner/Admin). A failed scan does not change the
  connection's health, which is about billing data.
**Consequences:** Azure and Google Cloud need their own inventory readers and rules. AI-written reviews (Phase 6) build on these findings.

**Addition (2026-12-31):** every scan stores what each resource is: type, ARN, name and what it belongs to (the server of an unnamed disk or
backup, from attachments and backup names). `identity.ts` does this once for all rules. Results from older scans show it after the next scan.

## ADR-024 — Customers connect their own AWS account (Accepted, 2026-12-31)
**Context:** launch plan step 1. The old template always made a bucket, left the cost export to the customer, and nothing told them
whether the setup worked.
**Decision:**
- **One public template with parameters** (`awsTemplate`). It holds nothing about a customer; the "Open AWS" link (CloudFormation quick
  create) passes the values. The role it trusts is fixed in the file, so a link cannot make a customer trust someone else. The button
  appears once `AWS_PLATFORM_ROLE_ARN` and `AWS_TEMPLATE_URL` are set; until then the page offers the filled-in file.
- **The template creates the FOCUS 1.0 export** (`AWS::BCMDataExports::Export`, us-east-1) with exactly the columns the loader reads; a
  test keeps the two lists equal. Customers with an export of their own get only the role.
- **Bucket names are made up by CloudOpt**, with a random ending: the bucket stays when a stack is deleted, so a fixed name would block
  connecting again. CloudOpt sees only file names inside the export folder.
- **Connection check** in the worker (own queue; the API has no way into customer clouds): access, bills, settings, with the exact
  missing permissions. One row per connection (`connection_checks`); the audit log keeps who asked. While a connection waits for its
  setup, CloudOpt looks every five minutes for a week. The first check that works starts the first scan and sync.
- **Waiting is not failing:** scheduled syncs skip AWS connections that never worked, and a new export may take 48 hours before its
  absence counts as a problem.
- **One connection per cloud account and organisation** (unique index), or its costs would count twice.
- **CloudOpt's own account** is described in `infra/aws/cloudopt-platform.yaml`: one role that can only enter other accounts' roles.
  CloudFormation, not Bicep, because it is AWS. Not deployed.
- **The public template lives in its own public bucket** (Rifat, 2026-12-31): CloudFormation links need an S3 address the customer can
  read. `infra/aws/public-template-bucket.yaml` makes one file readable, nothing else. `.trivyignore.yaml` exempts only that file, and only
  from three rules (public policy, public bucket, customer-managed key); every other file is still checked. Not deployed.
**Consequences:** connecting both a management account and one of its member accounts still counts the member's costs twice; to be solved
before the pilot. The templates have not been deployed to a real account yet. The hosted worker's way into the platform role (Azure managed
identity) comes with launch step 3.
