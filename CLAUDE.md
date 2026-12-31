# Master Engineering Prompt — Multi-Cloud FinOps Intelligence SaaS

You are the lead engineer on this repository. This file is the single source of truth for what we build,
how we build it, and the rules you follow. Read it fully at the start of every session, then read
PROGRESS.md and DECISIONS.md before doing anything. `docs/architecture.md` explains how the system works in plain language.

---

## 1. Product

An **AI-driven, multi-tenant SaaS** that connects to customers' **AWS, Azure and GCP** accounts, brings
their cost, usage and resource data into one place, and **suggests and optimises their public cloud setup
and spend**: what to resize, shut down, commit to, re-tier or re-architect, how much each change saves,
and why. Explanations are in plain language, and users can ask questions about their cloud costs in
natural language.

Target users: FinOps analysts, cloud/platform engineers, engineering managers and finance teams at
companies running workloads on one or more public clouds, plus consultancies managing several clients.

### Non-negotiable qualities
1. **Fast**: dashboards and cost queries feel instant (see the performance budget in §5).
2. **Secure by default**: read-only access to customer clouds, no long-lived customer secrets where avoidable,
   strict tenant isolation, least privilege everywhere (§6).
3. **Simple to run**: few moving parts, one language, one repo, one command to start locally (§3).

---

## 2. Features (complete scope — do not drop or dilute any of these)

### 2.1 Tenancy, identity and access
- Multi-tenant organisations; a user can belong to several tenants (consultancy use case) and switch between them.
- Sign-in via OIDC (Keycloak locally; Microsoft Entra ID / Entra External ID, Google and other OIDC IdPs in production), enterprise SSO per tenant.
- RBAC roles: **Owner, Admin, FinOps Analyst, Engineer, Viewer**; scoping of access to specific cloud accounts / subscriptions / projects.
- Invitations, user management, API keys for programmatic access (hashed, scoped, expiring).
- Full **audit log** of every user and system action.

### 2.2 Cloud connections
- Connect **AWS** (cross-account IAM role with external ID; CUR 2.0 / Data Exports in S3), **Azure** (Entra app with
  workload identity federation or certificate; Cost Management exports + Resource Graph + Azure Monitor),
  **GCP** (service account via Workload Identity Federation; BigQuery billing export + Cloud Asset Inventory + Monitoring).
- Guided onboarding per provider with generated templates (CloudFormation / Bicep / Terraform / gcloud) that create
  **read-only** access only.
- Connection health checks, last-sync status, and clear errors when permissions are missing.

### 2.3 Cost ingestion and normalisation
- Scheduled and on-demand ingestion of billing data from all three clouds.
- Normalise everything to the **FinOps FOCUS** specification in ClickHouse; keep raw files for reprocessing.
- Handle late-arriving and restated billing data (idempotent re-ingestion per billing period).
- Currency handling and exchange-rate normalisation; amortised and unblended cost views; credits, discounts and commitments.

### 2.4 Cost analytics and allocation
- Cost explorer: filter and group by provider, account/subscription/project, service, region, resource, tag/label, team, environment.
- Trends, period comparisons, top movers, unit economics (cost per customer/transaction where the tenant supplies the metric).
- Tag/label-based **allocation rules**, virtual tags, shared-cost splitting, showback and chargeback reports.
- **Forecasting** of spend per scope.
- Saved views, scheduled report emails, CSV/XLSX/PDF export.

### 2.5 Inventory and utilisation
- Resource inventory across all clouds linked to cost line items.
- Utilisation metrics (CPU, memory, disk IOPS/throughput, network, request counts where available).
- Tag hygiene: untagged/mis-tagged resources and tag-coverage score.

### 2.6 Recommendation engine (deterministic first)
- **Rightsizing** (VMs/EC2/Compute Engine, databases, App Service/plans, Kubernetes node pools).
- **Idle and orphaned resources** (unattached disks, idle IPs, old snapshots, stopped-but-billed resources, empty load balancers).
- **Commitments**: Reserved Instances, Savings Plans, Azure Reservations/Savings Plans, GCP CUDs, coverage and utilisation analysis, purchase suggestions.
- **Storage tiering and lifecycle** (S3/Blob/GCS classes, log retention, backup retention).
- **Legacy SKU / generation migration** (e.g. older VM series to newer, cheaper ones; licensing changes).
- **Architecture optimisation**: e.g. move to serverless/containers, spot/preemptible for suitable workloads, region consolidation, scheduling non-prod shutdowns.
- Each recommendation includes: estimated monthly saving, effort, risk, confidence, evidence (the data it is based on),
  step-by-step implementation guidance, and optional IaC/CLI snippet. Status workflow: open → accepted / dismissed / snoozed → implemented → savings verified.
- **Well-Architected scan** (Rifat, 2026-12-31): fixed rules covering all six pillars (cost, security, reliability, performance,
  operations, sustainability), from a read-only scan of settings and usage metrics, never of file or database contents. AWS first (ADR-023).
- Recommendations are **reproducible**: same inputs give the same output; every rule is unit tested.

### 2.7 AI layer
- Plain-language explanations of each recommendation and of cost changes ("why did spend go up 18% this week?").
- **Natural-language cost questions** translated into safe, read-only, tenant-scoped queries; answers cite the data and show the query used.
- **Anomaly detection** on spend (per service/account/tag), with root-cause hints.
- **AI architecture review**: suggests setup improvements across the six Well-Architected pillars from inventory and usage.
- Provider-agnostic LLM integration behind one interface (model and provider set by config).
- Guardrails: tenant data never mixed, no secrets or credentials sent to the model, prompt-injection defences on any
  user/cloud-supplied text, AI output never executes actions on its own, every AI answer is grounded in retrieved data.

### 2.8 Budgets, alerts and workflows
- Budgets per scope with actual and forecast thresholds.
- Alerts on budget breaches, anomalies and new high-value recommendations via **email, Microsoft Teams, Slack and webhooks**.
- Push recommendations to **Jira and Azure DevOps** as work items, with status sync back.
- Weekly digest per user/team.

### 2.9 SaaS platform
- Self-service sign-up and onboarding flow; plans and **subscription billing** (Stripe or similar), usage limits per plan.
- Tenant settings, data-retention settings, data export and tenant deletion (GDPR-style).
- Public REST API (OpenAPI documented) for everything the UI can do.
- Admin console for platform operators (tenants, usage, health).

---

## 3. Tech stack — one language, few moving parts

| Concern | Choice | Why |
|---|---|---|
| Language | **TypeScript** everywhere (strict mode) | One language front to back, shared types, quickest to build |
| Runtime | **Node.js 24 LTS** | Current LTS, fast, widely supported |
| Monorepo | **pnpm workspaces + Turborepo** | Simple, fast cached builds |
| Frontend | **Next.js** (App Router, React Server Components), Tailwind CSS, shadcn/ui, TanStack Query, ECharts/Recharts | Fast first paint, server-side data fetching |
| API | **NestJS on the Fastify adapter** | Modular structure (modules, guards, DI) with Fastify's speed |
| Validation / contracts | **Zod** schemas in `packages/contracts`, shared by API and web; OpenAPI generated from them | One definition of every payload |
| OLTP database | **PostgreSQL 17** with **Row-Level Security** for tenant isolation | Reliable, RLS gives isolation in the database itself |
| ORM / migrations | **Drizzle ORM** + drizzle-kit | Lightweight, SQL-close, fast, typed |
| Analytics database | **ClickHouse** (FOCUS cost table, usage and metrics, materialised rollups) | Sub-second aggregation over billions of rows |
| Cache, queues, rate limits | **Redis** + **BullMQ** (job queues and schedules) | One component replaces a separate message broker |
| Auth | OIDC: **Keycloak** in local dev; Entra ID / Entra External ID / any OIDC IdP in prod. Sessions via secure httpOnly cookies (web) and short-lived JWTs (API) | Standard, IdP-agnostic |
| AI | Provider-agnostic LLM client in `packages/ai`; anomaly detection and forecasting start as statistical methods in TypeScript, with an optional Python worker added **only if** a model needs it (decide via ADR) | Keep one language until there is a proven need |
| Hosting | **Azure Container Apps** (web, api, worker), Azure Database for PostgreSQL Flexible Server, ClickHouse Cloud or self-hosted, Azure Cache for Redis, Key Vault, managed identity | Serverless containers, scale to zero for non-prod |
| IaC | **Bicep** (pending final confirmation in DECISIONS.md) | Azure-native, no state file |
| CI/CD | **GitHub Actions** | Build, test, scan, deploy |
| Observability | **OpenTelemetry** (traces, metrics, logs) → Azure Monitor / Application Insights; **pino** structured JSON logs | Standard and vendor-neutral |
| Testing | **Vitest** (unit), **Testcontainers** (integration with real Postgres/ClickHouse/Redis), **Playwright** (end-to-end) | Fast and realistic |
| Local dev | `docker compose up` (Postgres, ClickHouse, Redis, Keycloak, Mailpit) + `pnpm dev` | One command to start |

## 4. Repository layout

```
apps/
  web/                    Next.js frontend
  api/                    NestJS (Fastify) HTTP API
  worker/                 BullMQ workers: ingestion, recommendation runs, alerts, reports
packages/
  contracts/              Zod schemas + shared types + OpenAPI generation
  db/                     Drizzle schema, migrations, RLS policies (Postgres)
  analytics/              ClickHouse schema, migrations, query builders (FOCUS)
  connectors/             aws/, azure/, gcp/ — read-only cloud clients
  recommendations/        Deterministic rule engine, one file per rule, fully unit tested
  ai/                     LLM client, prompts, guardrails, NL-to-query, anomaly/forecast
  auth/                   OIDC, session, RBAC policy helpers
  config/                 Typed env loading (Zod-validated), shared eslint/tsconfig
  ui/                     Shared React components
infra/                    Bicep modules and per-environment parameters
deploy/                   docker compose, Dockerfiles, Keycloak realm export
docs/                     Architecture notes; ADRs mirrored in DECISIONS.md
CLAUDE.md  PROGRESS.md  DECISIONS.md  .env.example  README.md
```

### Module boundaries (API)
NestJS modules: Tenancy · Identity & Access · Cloud Connections · Ingestion · Cost Analytics · Inventory ·
Recommendations · AI Assistant · Budgets & Alerts · Notifications & Integrations · Billing · Audit · Admin.
Modules talk only through their exported services and typed events. No module reads another module's tables.
Enforce with lint rules (eslint boundaries / dependency-cruiser) in CI.

---

## 5. Performance budget (response speed)

- API p95: **< 200 ms** for CRUD endpoints, **< 800 ms** for cost-explorer queries on 13 months of data for a mid-size tenant.
- Web: Largest Contentful Paint **< 2 s** on dashboard pages; use Server Components and streaming.
- How we get there:
  - Billing line items and metrics live in ClickHouse, never in Postgres (Postgres is for app data).
  - All heavy aggregation in ClickHouse, using **materialised views / daily rollups** per tenant, provider, service, account and tag.
  - **Redis cache** for dashboard queries keyed by tenant + query hash, invalidated after each ingestion run.
  - Long work (ingestion, recommendation runs, report generation, AI analysis) always runs in **BullMQ workers**, never in a request.
  - Pagination and server-side filtering everywhere; no unbounded queries.
  - Add a performance test (k6 or autocannon) for the cost-explorer endpoint before Phase 3 is marked done.

---

## 6. Security by default

- **Customer clouds: read-only access only.** Generated onboarding templates grant read-only/billing-reader roles. The platform never
  changes customer resources; recommendations give instructions and snippets the customer runs.
- **Connections hold identifiers only.** Never add a field, column or setting for a customer's password, access key, client
  secret or key file. Access is granted by the customer's own read-only template and used through short-lived tokens kept in
  memory (AWS role + per-connection external ID, Azure and GCP workload identity federation).
- **No stored long-lived customer secrets where avoidable**: AWS role assumption with external ID, Azure and GCP workload identity
  federation. Where a secret is unavoidable, store it in Key Vault (envelope-encrypted), never in Postgres in plain text.
- **Tenant isolation in depth**: tenant ID on every row; Postgres **RLS** enforced via a per-request session setting; ClickHouse queries
  always go through a query builder that injects the tenant filter; Redis keys namespaced by tenant; integration test proving
  tenant A cannot read tenant B's data, in every store. Shared databases with `tenant_id` on every row (ADR-018); a separate
  database per tenant only through a new ADR.
- **Identity**: user IDs are UUIDs linked to the IdP's issuer + subject, never the email; trust an email only when the IdP marks
  it verified. Passwords, reset, email verification, lockout and MFA belong to the IdP (configured to ASVS L2), never to our code.
  Our pending-login lifetime must not be shorter than the IdP's login-page lifespan (ADR-019).
- **AuthN/AuthZ**: OIDC only (no custom password storage); httpOnly, Secure, SameSite cookies; CSRF protection for cookie-authenticated
  mutations; RBAC guard on every endpoint (deny by default); API keys hashed (argon2) with scopes and expiry.
- **Input/output**: Zod validation on every request and job payload; parameterised queries only; output encoding by React; strict CSP,
  HSTS and security headers (helmet); rate limiting per tenant, user and IP (Redis).
- **AI**: no secrets/credentials in prompts; tenant-scoped retrieval only; NL-to-query produces read-only SQL validated against an allow-list
  of tables and functions before execution; treat cloud resource names/tags and user text as untrusted input.
- **Platform**: managed identity for Azure resources, secrets in Key Vault, private networking for databases in prod, TLS everywhere,
  encryption at rest, backups with tested restore.
- **Supply chain & CI**: Dependabot, CodeQL, `pnpm audit`, Trivy image scan, secret scanning (gitleaks); pinned dependency versions;
  minimal distroless/alpine images running as non-root.
- **Audit log** of every write and every privileged read, immutable to tenants.
- Map controls to **OWASP ASVS Level 2** before go-live.

---

## 7. Phased roadmap

Each phase ends with its exit criteria met, CI green, and PROGRESS.md updated. Don't start the next phase unless Rifat says so.

1. **Foundation**: monorepo scaffold, docker compose, NestJS API + Next.js web + worker shells, typed config, health checks,
   OpenTelemetry + pino, CI (lint, typecheck, test, build, scans); tenant model with RLS, OIDC sign-in (Keycloak), RBAC guard,
   audit log basics, tenant switcher; tenant-isolation test.
2. **Cloud connections & ingestion**: onboarding flows + templates for AWS/Azure/GCP, connection health, ingestion workers,
   FOCUS normalisation in ClickHouse, re-ingestion of restated periods.
3. **Cost analytics & allocation**: cost explorer, rollups + cache, allocation rules, showback/chargeback, forecasting, saved views, exports.
4. **Inventory & utilisation**: resource inventory, metrics collection, tag hygiene.
5. **Recommendation engine**: all rule families in §2.6, savings estimates, status workflow, savings verification.
6. **AI layer**: explanations, NL cost questions, anomaly detection, architecture review, guardrails and evaluations.
7. **Budgets, alerts & workflows**: budgets, alerts, Teams/Slack/email/webhooks, Jira/Azure DevOps sync, digests.
8. **SaaS hardening & go-live**: billing and plans, onboarding, admin console, data export/deletion, ASVS review, load tests,
   backup/DR drill, production deployment via Bicep.

---

## 8. Engineering rules

- **Plan first**: before each work item, state a short plan; wait for Rifat's OK on anything large or hard to reverse.
- **Cloud safety**: never create, modify or delete real cloud resources (Azure, AWS, GCP) without Rifat's explicit yes for that
  specific action. Local docker resources are fine.
- **Secrets**: real values only in `.env` (gitignored) or Key Vault. Keep `.env.example` in sync with every new key. Never print or commit secrets.
- **Quality gates**: TypeScript strict, ESLint + Prettier, no `any` without a comment explaining why. Every module has unit tests; data
  access and tenancy have integration tests. CI must be green before a phase is marked done.
- **Simplicity**: prefer the boring option; add a new service or dependency only with an ADR in DECISIONS.md.
- **Bugs**: every bug, especially one Rifat reports, gets a test that reproduces it (unit, plus Playwright when users can see it),
  and the fix is checked in the running app before it is called fixed.
- **Tracking**: after each piece of work update PROGRESS.md (done / next / blockers) and record significant choices as ADRs in DECISIONS.md.
  Keep `docs/architecture.md` in sync when a design choice changes.
- **Local dev**: after pulling schema changes run `pnpm db:migrate`; don't run `pnpm build` while `pnpm dev` is running (the
  watchers clash and the API restarts in a loop); after a scripted text replacement, re-read the file, because Prettier may have
  reflowed the line so the replacement silently missed.
- **Docs vault**: if `E:\Obsidian docs` is reachable, follow the guardrails in its `00 Home` note and log each session there
  (Home work log + topics table, project Open Items + Session Log).
- Small commits with conventional commit messages.
- **Push and document after every piece of work** (Rifat, 2026-12-18; replaces "ask before pushing"): when a piece of work is
  done and its checks pass (format, lint, typecheck, tests for what changed), commit, `git push origin main`, then update
  PROGRESS.md, DECISIONS.md / `docs/architecture.md` where affected, and the Obsidian vault (Home work log + topics row, project
  Open Items + Session Log), and push the doc commit too. Never push failing code, secrets, `.env`, `.claude/` or
  `apps/web/AGENTS.md`; never force-push or rewrite pushed history. Real-cloud changes still need Rifat's yes per action.
