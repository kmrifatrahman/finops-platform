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

Prerequisites: Node.js 24 (>= 24.11.1), pnpm 12.29.0 (`npm i -g pnpm@12.29.0`), Docker Desktop.
The repo must live on an NTFS (or other link-capable) drive; pnpm cannot work on exFAT.

1. `node scripts/create-dev-env.mjs` writes `.env` from `.env.example` with random secrets (never commit `.env`).
2. `pnpm install`
3. `pnpm infra:up` starts Postgres, ClickHouse, Redis, Keycloak and Mailpit and waits until healthy.
4. `pnpm db:migrate && pnpm db:seed && pnpm analytics:migrate` creates the schemas and two demo tenants.
5. `pnpm build`, then `pnpm dev` (web on :3000, API on :4000, worker).
6. Open http://localhost:3000 and sign in as `alice` (Owner of Acme Corp, Viewer of Globex) or `bob` (Admin of Globex);
   the password is `KC_DEV_USER_PASSWORD` in `.env`.

| Service | URL |
|---|---|
| Web | http://localhost:3000 |
| API health | http://localhost:4000/health/live, http://localhost:4000/health/ready |
| Keycloak admin | http://localhost:8080 (user `admin`, password from `.env`) |
| Mailpit | http://localhost:8025 |
| ClickHouse HTTP | http://localhost:8123 |

Checks (same as CI): `pnpm format:check`, `pnpm lint`, `pnpm lint:deps`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
Integration tests (Docker needed, starts throwaway containers): `pnpm test:integration`.
End-to-end (stack running as above): `pnpm --filter @finops/web test:e2e`.
Stop the dependencies with `pnpm infra:down` (data volumes are kept).
