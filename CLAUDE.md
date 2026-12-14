# CLAUDE.md — Multi-Cloud FinOps Intelligence SaaS

## What we're building
An AI-driven, multi-tenant SaaS that connects to customers' AWS, Azure and GCP accounts,
ingests cost and resource data, and **recommends and optimises cloud setup and spend**
(rightsizing, idle resources, commitments, storage tiering, architecture improvements),
with plain-language AI explanations and natural-language querying.

Production-grade from day one: multi-tenant isolation, security, observability, CI/CD.

## Tech stack (fixed unless I approve a change)
| Layer | Choice |
|---|---|
| Frontend | Next.js (App Router) + TypeScript, Tailwind, shadcn/ui |
| Backend | ASP.NET Core (.NET 8+) **modular monolith**, one module per bounded context |
| OLTP DB | PostgreSQL (tenants, users, connections, recommendations, settings) |
| Analytics DB | ClickHouse (cost line items, usage, metrics time series) |
| Cache | Redis |
| Messaging | Azure Service Bus (ingestion jobs, recommendation runs, notifications) |
| Hosting | Azure Container Apps; IaC with Bicep (or Terraform; decide in Phase 1, record in DECISIONS.md) |
| CI/CD | GitHub Actions |
| Observability | OpenTelemetry → Azure Monitor / Application Insights; structured logging (Serilog) |
| Local dev | docker compose (Postgres, ClickHouse, Redis, Service Bus emulator or local substitute) |

## Repo layout (target)
```
/apps/web                 Next.js frontend
/src/Api                  ASP.NET Core host (composition root)
/src/Modules/<Module>     One folder per module: Domain, Application, Infrastructure, Contracts
/src/BuildingBlocks       Shared kernel: tenancy, auth, messaging, persistence abstractions
/src/Workers              Background workers (ingestion, recommendation engine)
/tests                    Unit, integration (Testcontainers), architecture tests
/infra                    IaC (Bicep/Terraform), environments: dev, staging, prod
/deploy                   docker compose, container definitions
/docs                     Architecture notes, ADRs
PROGRESS.md               Phase tracker; update after every piece of work
DECISIONS.md              Architecture decision log (short ADRs)
.env.example              Every config key, no secrets
```

## Modules (bounded contexts)
Tenancy · Identity & Access (RBAC) · Cloud Connections · Ingestion · Cost Analytics ·
Inventory · Recommendations · AI Assistant · Budgets & Alerts · Notifications · Billing (SaaS)

Modules talk through **Contracts** (public interfaces and integration events) only. No reaching into
another module's DB tables. Enforce with architecture tests (NetArchTest or similar).

## Phased roadmap
1. **Foundation**: repo scaffold, tenant model (shared DB + tenant_id + Postgres RLS), auth
   (Entra ID / OIDC, Microsoft Entra External ID for customers), RBAC (Owner, Admin, FinOps Analyst, Viewer),
   Postgres + ClickHouse + Redis wiring, migrations, docker compose, CI pipeline, OpenTelemetry, health checks.
2. **Cloud connections & cost ingestion**: AWS (CUR 2.0 / Data Exports via cross-account role),
   Azure (Cost Management exports via service principal / workload identity),
   GCP (BigQuery billing export via service account). Normalise all to the **FOCUS** spec in ClickHouse.
3. **Cost analytics & allocation**: cost explorer API + UI, tag/label-based allocation, showback,
   trends, forecasts.
4. **Inventory & utilisation**: resource metadata and utilisation metrics (CPU, memory, IOPS, network)
   per provider, linked to cost line items.
5. **Recommendation engine (rules first)**: rightsizing, idle/orphaned resources, RI/Savings Plan/CUD
   coverage, storage tiering, legacy SKU migration. Each recommendation has estimated monthly saving,
   confidence and risk, and is reproducible.
6. **AI layer**: LLM explanations of recommendations, natural-language cost queries (text → safe,
   tenant-scoped query), anomaly detection, architecture optimisation suggestions. Guardrails:
   tenant isolation, no raw secrets to the model, cite the data behind every answer.
7. **Budgets, alerts & workflows**: budgets, anomaly alerts, email/Teams/Slack notifications,
   push recommendations to Jira / Azure DevOps as work items.
8. **SaaS hardening & go-live**: subscription billing, onboarding flow, audit log, rate limiting,
   security review (OWASP ASVS), backup/DR, load testing, prod deployment.

Do not start a phase until the previous one's exit criteria in PROGRESS.md are met, unless I say so.

## Working rules
- **Plan first**: before each work item, state the plan in a few lines and wait for my OK on anything large.
- **Cloud safety**: never create, modify or delete real cloud resources (Azure, AWS, GCP) without my
  explicit yes for that specific action. Local docker resources are fine.
- **Secrets**: real values only in `.env` (gitignored) or Key Vault. Keep `.env.example` in sync with
  every new key. Never print or commit secrets.
- **Tests**: every module ships with unit tests; data access and tenancy get integration tests
  (Testcontainers). CI must be green before a phase is marked done.
- **Tenant isolation is non-negotiable**: every query is tenant-scoped; add a test proving one tenant
  can't read another's data.
- **Tracking**: after each piece of work, update PROGRESS.md (done / next / blockers) and add an ADR to
  DECISIONS.md for any significant choice.
- **Docs vault**: if `E:\Obsidian docs` is reachable, follow the guardrails in its `00 Home` note and
  log each session there too (Home work log + topics table, project Open Items + Session Log).
- Keep commits small, with conventional commit messages. Ask before pushing.
