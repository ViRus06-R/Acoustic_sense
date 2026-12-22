#!/bin/sh
# Runs once, when the pgdata volume is first created (docker-entrypoint-initdb.d).
# Creates the login role Grafana uses. It gets SELECT on the monitoring tables only (nodes, telemetry,
# alerts, ...; never users, sessions or tokens), granted by scripts/ci/configure-stack.mjs once the app
# has created its schema. The password comes from GRAFANA_DB_PASSWORD in .env, never from git.
set -eu
: "${GRAFANA_DB_PASSWORD:?GRAFANA_DB_PASSWORD is required}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
     -v grafana_pw="$GRAFANA_DB_PASSWORD" <<'SQL'
CREATE ROLE grafana_ro LOGIN PASSWORD :'grafana_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT CONNECT ON DATABASE acoustic_sense TO grafana_ro;
GRANT USAGE ON SCHEMA public TO grafana_ro;
ALTER ROLE grafana_ro SET default_transaction_read_only = on;
ALTER ROLE grafana_ro SET statement_timeout = '10s';
SQL
echo "[db-init] role grafana_ro created (no table access until configure-stack grants it)"
