# How CloudOpt works

Plain-language overview of the main design choices. Details and reasons are in `DECISIONS.md` (ADR numbers below);
scope and rules are in `CLAUDE.md`.

## 1. Tenancy: one shared database, isolated per organisation (ADR-012, ADR-015, ADR-018)

- A **tenant** is an organisation (a customer company). A user can belong to several organisations with a different role in
  each (consultancy use case) and switches between them in the header.
- All customers share one Postgres database and one ClickHouse database. **Every row carries `tenant_id`.**
- Isolation is enforced in layers:
  - **Postgres row-level security:** the database itself hides other tenants' rows, based on the tenant and user set for each
    request. Code that forgets a `WHERE tenant_id = …` still cannot read another tenant's data.
  - **ClickHouse:** every query goes through a query builder that adds the tenant filter, and the API's database user is
    limited by row policies to the tenant named on each query (ADR-020).
  - **Redis:** keys are prefixed with the tenant ID.
  - Integration tests prove tenant A cannot read tenant B in every store.
- Finding, exporting or deleting one customer's data is one filter (`tenant_id = …`); deleting an organisation cascades to its
  rows.
- Why shared and not one database per customer: sign-up is instant and cheap (subscriptions), migrations run once, and the admin
  console and billing see all tenants with one query. A dedicated database can be offered later as a premium plan if a customer
  or regulation requires physical separation; all data access goes through one per-request context, so it can be routed.

## 2. Users and sign-in (ADR-013, ADR-019)

- Sign-in uses **OIDC**, the standard behind "Sign in with Google". Locally the identity provider is **Keycloak** (a container
  at `http://localhost:8080`); in production Microsoft Entra External ID or Keycloak (decided in Phase 8), plus company SSO.
- **CloudOpt never sees or stores passwords.** The identity provider owns the login pages, password rules, reset, email
  verification, lockout and two-factor sign-in.
- Flow: the web app sends the user to the identity provider → the user signs in there → the provider returns a signed token →
  the web app checks it and keeps the tokens server-side in Redis; the browser only gets an httpOnly session cookie.
- The first sign-in creates the CloudOpt user automatically. A user without an organisation is asked to create one and becomes
  its Owner.
- **The user ID is a random UUID**, linked to the provider's fixed ID for that person (issuer + subject). The email is stored
  for display, notifications and invitations, but it is not the ID: emails change, there can be several identity providers, and
  the audit log needs an ID that never changes. An email is trusted only when the provider says it is verified.
- Roles per organisation: Owner, Admin, FinOps Analyst, Engineer, Viewer. Every API endpoint is denied unless it declares who
  may call it.

## 3. Reaching customer clouds (ADR-017)

The customer never gives CloudOpt a password, key or secret. There is no field for one anywhere.

1. In CloudOpt the customer enters only **identifiers**: AWS account ID and bucket; Azure directory, subscription and storage
   account; GCP billing account, project and dataset.
2. CloudOpt generates a **read-only setup template**. The customer runs it in their own cloud console, signed in with their own
   admin account. It creates the trust: "CloudOpt's identity may read billing and inventory data".
3. CloudOpt then asks the cloud for a **short-lived token** (about an hour) each time it reads, and keeps it only in memory.

| Cloud | Customer's template creates | CloudOpt signs in by |
|---|---|---|
| AWS | IAM role `CloudOptReadOnly` trusting CloudOpt's AWS identity, only with this connection's **external ID** | STS `AssumeRole` with role ARN + external ID → temporary keys |
| Azure | Admin consent to CloudOpt's multi-tenant Entra app + 4 reader roles | Token for the customer's directory; the app proves itself with workload identity federation (no client secret) |
| GCP | Reader roles for CloudOpt's service account | Workload Identity Federation → acts as that service account (no key file) |

- **How a customer connects AWS (ADR-024):** the "Open AWS" button opens CloudFormation with our template filled in; it creates the role
  and a daily cost export. The worker then checks access, bills and settings, shows what is missing, and starts the first scan and sync.
- The **external ID** is random per connection, so another customer cannot point CloudOpt at someone else's AWS role.
- The customer revokes access by deleting the role, app consent or binding on their side.
- Status in development: CloudOpt's own identities do not exist yet (templates show placeholders and a warning); the sign-in
  code and health check arrive in Phase 2 Step 3. Creating real identities needs Rifat's yes per resource.

## 4. Getting billing data in (ADR-020)

1. Every 6 hours, and when an Owner or Admin clicks **Sync now**, a sync run is recorded for the connection and handed to the
   worker. A connection never has two syncs at once.
2. The worker asks the connection's billing source for each month's files. The first sync loads three months; later syncs reload
   the current and previous month, because providers correct (restate) recent bills.
3. Each file is saved unchanged (raw copy) and then loaded by ClickHouse, which maps it to the FOCUS standard.
4. The new load replaces the month's previous load, and the daily summary for that month is rebuilt. Loading the same month
   twice never double counts.
5. The run is marked done, the connection healthy, and the organisation's dashboard cache is cleared.

If a sync fails three times, the run and the connection show a plain message: either what the customer can fix (for example a
missing permission) or "a temporary problem on our side"; technical details stay in our logs. Every 5 minutes the worker re-sends
syncs that never reached it and gives up on syncs stuck for 2 hours. When a connection is deleted, the database records it and
the worker removes its cost data and raw files within minutes.

In development the source is **sample data** generated per connection (no cloud access); the page says so. With
`INGESTION_SOURCE=cloud` the worker reads real bills: AWS FOCUS exports or older Cost and Usage Reports, and Azure FOCUS exports
(tested with fakes only so far); Google Cloud comes next. In development it can use your own AWS login. Either way the AWS clients
refuse every call that is not a read (ADR-022). If no bill files are found, the sync fails and says so.

The dashboard asks the API for one summary per organisation: recent billing months, cost per day, and the split by service, region
and account. The answer is cached in Redis until new data arrives; without Redis it is computed each time.

European Central Bank exchange rates are loaded daily; costs keep their original currency
and are converted when queried.

ClickHouse users: the API reads as `finops_reader`, which only ever sees the organisation named on each query (a query without one
fails); the worker writes as `finops_ingest`. In Postgres the worker uses its own `finops_worker` role, limited to connections,
sync and scan runs, and recommendations.

## 5. Scanning for improvements (ADR-023)

1. Once a day, and when an Owner or Admin clicks **Scan now**, the worker reads the settings of an AWS account in every region, plus
   14 days of usage metrics. It never opens files, databases, logs or secrets.
2. Fixed rules (`packages/recommendations`) check the six Well-Architected pillars: cost, security, reliability, performance,
   operations and sustainability. AWS's own saving suggestions are included. The same account and bill always give the same result.
3. Each finding is stored with its evidence, steps and, where possible, a command to copy. Savings are taken from the real bill.
4. The **Recommendations** page shows them. People accept, snooze, dismiss or mark them as done; the next scan confirms a fix or
   reopens it. Anything the scan could not read is listed, and is never reported as fixed.

CloudOpt cannot carry out a recommendation: its AWS clients refuse anything but reads, so the customer runs the steps.

## 6. Where data lives

| Store | Holds | Why |
|---|---|---|
| **Postgres** | App data: organisations, users, roles, cloud connections, sync and scan runs, recommendations, audit log; later budgets | Many small, safe reads and writes, with row-level security |
| **ClickHouse** | Cost data: billing line items (FOCUS format), daily rollups, exchange rates; later usage metrics | Totals over millions or billions of rows in well under a second (cost explorer budget: < 800 ms for 13 months) |
| **Redis** | Web sessions, login flows, dashboard cache, rate limits, BullMQ job queues | Fast and short-lived |
| **Local disk (`.data/raw`) → Azure Blob** | Raw billing files as downloaded, for reprocessing | Restated bills can be reloaded without asking the cloud again |

Billing line items never go into Postgres. Long work (ingestion, recommendation runs, reports, AI analysis) always runs in the
worker, never inside a web request.
