-- Phase 2 ingestion (ADR-020): FOCUS line items, a daily rollup that can be rebuilt per connection and
-- billing period, exchange rates, and database-level tenant isolation for the API's reader user.

-- cost_daily never held data before ingestion existed; it is recreated with connection_id and
-- billing_period_start so one connection's month can be replaced when a bill is restated.
DROP TABLE IF EXISTS cost_daily;

-- One row per billing line, FOCUS column names in snake_case. provider_name holds our provider code
-- (aws, azure, gcp). Each load of a (tenant, connection, billing period) gets its own load_id; after a
-- load completes, rows of older loads for that slice are deleted (restatements never double count).
CREATE TABLE IF NOT EXISTS focus_line_items
(
    tenant_id                UUID,
    connection_id            UUID,
    billing_period_start     Date,
    load_id                  UUID,
    provider_name            LowCardinality(String),
    billing_account_id       String,
    billing_account_name     String,
    sub_account_id           String,
    sub_account_name         String,
    charge_period_start      DateTime64(3, 'UTC'),
    charge_period_end        DateTime64(3, 'UTC'),
    charge_date              Date,
    charge_category          LowCardinality(String),
    charge_class             LowCardinality(String),
    charge_description       String,
    pricing_category         LowCardinality(String),
    commitment_discount_id   String,
    commitment_discount_type LowCardinality(String),
    service_name             LowCardinality(String),
    service_category         LowCardinality(String),
    region_id                LowCardinality(String),
    availability_zone        LowCardinality(String),
    resource_id              String,
    resource_name            String,
    resource_type            LowCardinality(String),
    sku_id                   String,
    consumed_quantity        Float64,
    consumed_unit            LowCardinality(String),
    billing_currency         LowCardinality(String),
    billed_cost              Decimal(28, 10),
    effective_cost           Decimal(28, 10),
    list_cost                Decimal(28, 10),
    tags                     Map(String, String)
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(billing_period_start)
ORDER BY (tenant_id, connection_id, billing_period_start, load_id, charge_date, service_name);

-- Daily rollup per tenant. tenant_id leads the sort key: every query filters on it first.
CREATE TABLE IF NOT EXISTS cost_daily
(
    tenant_id            UUID,
    charge_date          Date,
    connection_id        UUID,
    billing_period_start Date,
    provider_name        LowCardinality(String),
    billing_account_id   String,
    sub_account_id       String,
    service_name         LowCardinality(String),
    service_category     LowCardinality(String),
    region_id            LowCardinality(String),
    charge_category      LowCardinality(String),
    billing_currency     LowCardinality(String),
    billed_cost          Decimal(28, 10),
    effective_cost       Decimal(28, 10),
    list_cost            Decimal(28, 10)
)
ENGINE = SummingMergeTree((billed_cost, effective_cost, list_cost))
PARTITION BY toYYYYMM(charge_date)
ORDER BY (tenant_id, charge_date, connection_id, billing_period_start, provider_name, billing_account_id, sub_account_id, service_name, service_category, region_id, charge_category, billing_currency);

-- European Central Bank daily reference rates: units of `currency` per 1 EUR. Not tenant data.
CREATE TABLE IF NOT EXISTS fx_rates
(
    rate_date     Date,
    currency      LowCardinality(String),
    units_per_eur Decimal(18, 8),
    fetched_at    DateTime DEFAULT now()
)
ENGINE = ReplacingMergeTree(fetched_at)
ORDER BY (currency, rate_date);

-- Access roles. Users (with passwords) are provisioned outside migrations: by `pnpm analytics:migrate`
-- from .env locally and in CI, by infrastructure elsewhere.
-- Reader (API): read only, and row policies limit it to the tenant passed as the SQL_tenant_id query
-- setting. A query without that setting fails instead of returning every tenant.
CREATE ROLE IF NOT EXISTS finops_reader_role;
GRANT SELECT ON focus_line_items TO finops_reader_role;
GRANT SELECT ON cost_daily TO finops_reader_role;
GRANT SELECT ON fx_rates TO finops_reader_role;
CREATE ROW POLICY IF NOT EXISTS tenant_isolation ON focus_line_items
    USING tenant_id = toUUID(getSetting('SQL_tenant_id')) TO finops_reader_role;
CREATE ROW POLICY IF NOT EXISTS tenant_isolation ON cost_daily
    USING tenant_id = toUUID(getSetting('SQL_tenant_id')) TO finops_reader_role;

-- Ingest (worker): loads, rebuilds and replaces data across tenants; no schema changes.
CREATE ROLE IF NOT EXISTS finops_ingest_role;
GRANT SELECT, INSERT, ALTER DELETE ON focus_line_items TO finops_ingest_role;
GRANT SELECT, INSERT, ALTER DELETE ON cost_daily TO finops_ingest_role;
GRANT SELECT, INSERT ON fx_rates TO finops_ingest_role;
