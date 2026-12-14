# FinOps Platform

AI-driven, multi-tenant SaaS that connects to AWS, Azure and GCP and **suggests and optimises cloud setup and cost**:
cost analytics, allocation, rightsizing, idle resources, commitments, storage tiering, anomaly detection and
plain-language AI explanations.

**Stack:** TypeScript monorepo — Next.js (web), NestJS on Fastify (API), BullMQ workers · PostgreSQL (RLS) ·
ClickHouse · Redis · OIDC (Keycloak locally) · Azure Container Apps.

- [CLAUDE.md](CLAUDE.md): master engineering prompt (features, stack, security, roadmap, rules)
- [PROGRESS.md](PROGRESS.md): current status and next steps
- [DECISIONS.md](DECISIONS.md): architecture decisions

## Local setup
1. Copy `.env.example` to `.env` and fill in values (never commit `.env`).
2. Setup commands (`docker compose up`, `pnpm install`, `pnpm dev`) arrive with the Phase 1 skeleton.
