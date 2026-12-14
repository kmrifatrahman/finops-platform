#!/bin/sh
# Creates the least-privilege runtime role used by the API (DATABASE_APP_URL).
# It owns nothing and cannot bypass RLS; table grants are added by migrations.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_password="$POSTGRES_APP_PASSWORD" <<'SQL'
CREATE ROLE finops_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CONNECT ON DATABASE finops TO finops_app;
GRANT USAGE ON SCHEMA public TO finops_app;
SQL
