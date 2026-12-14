-- Daily cost rollup per tenant (FOCUS column names, snake_case). The raw FOCUS line-item table
-- arrives with ingestion in Phase 2 and feeds this table through a materialised view.
-- tenant_id leads the sort key: every query filters on it first (see src/tenant-query.ts).
CREATE TABLE IF NOT EXISTS cost_daily
(
    tenant_id            UUID,
    charge_date          Date,
    provider_name        LowCardinality(String),
    billing_account_id   String,
    sub_account_id       String,
    service_name         LowCardinality(String),
    region_id            LowCardinality(String),
    billing_currency     LowCardinality(String),
    billed_cost          Decimal(18, 6),
    effective_cost       Decimal(18, 6)
)
ENGINE = SummingMergeTree((billed_cost, effective_cost))
PARTITION BY toYYYYMM(charge_date)
ORDER BY (tenant_id, charge_date, provider_name, billing_account_id, sub_account_id, service_name, region_id, billing_currency);
