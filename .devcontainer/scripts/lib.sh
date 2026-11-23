#!/usr/bin/env bash
# Shared helpers for the db:* and integrate:* npm scripts.
#
# These run *inside* the dev container (the "app" service) and talk to the
# HOST Docker daemon to control the sibling containers ("postgres" and the
# integration-profile services), via the
# docker-outside-of-docker devcontainer feature (it bind-mounts the host's
# /var/run/docker.sock and installs the docker CLI here).
#
# IMPORTANT: never run `docker compose down` (project-wide) from these
# scripts. This compose project also contains the "app" service -- i.e. the
# very dev container these scripts run in -- so a project-wide down would
# tear down the container you're working in. Always scope commands to the
# services you mean explicitly (up -d postgres / stop postgres /
# integration_compose up ... "${INTEGRATION_SERVICES[@]}" / etc).

set -euo pipefail

COMPOSE_FILE="/workspace/.devcontainer/docker-compose.yml"

# The services in docker-compose.yml's "integration" profile, i.e. the dev
# deployment that `npm run integrate` brings up. Never includes "app".
INTEGRATION_SERVICES=(gateway auth product-search cart checkout web)

# The database the integration services use (PGDATABASE in
# docker-compose.yml). Recreated on every `npm run integrate`.
INTEGRATION_DB="integrationdb"

# The git-ignored file docker compose reads secrets and credentials from
# (template: .devcontainer/.env.example).
DOTENV_FILE="/workspace/.devcontainer/.env"

# Prints the value of NAME in .devcontainer/.env, without surrounding double
# quotes; prints nothing if the file or the variable isn't there.
dotenv_value() {
  local name="$1" value
  [ -f "$DOTENV_FILE" ] || return 0
  value="$({ grep -E "^${name}=" "$DOTENV_FILE" || true; } | tail -n 1 | cut -d= -f2- | tr -d '\r')"
  value="${value#\"}"
  echo "${value%\"}"
}

# Database credentials, never hard-coded: the dev container gets PGUSER and
# PGPASSWORD from .devcontainer/.env through docker-compose.yml; a container
# created before that reads them from the file directly.
DB_USER="${PGUSER:-$(dotenv_value POSTGRES_USER)}"
DB_PASSWORD="${PGPASSWORD:-$(dotenv_value POSTGRES_PASSWORD)}"

require_db_credentials() {
  if [ -z "$DB_USER" ] || [ -z "$DB_PASSWORD" ]; then
    echo "error: no database credentials. Set POSTGRES_USER and POSTGRES_PASSWORD" >&2
    echo "  in .devcontainer/.env (copy .devcontainer/.env.example), then rebuild" >&2
    echo "  the dev container or re-run this command." >&2
    exit 1
  fi
}

# psql against the dev postgres server as the dev database user.
dev_psql() {
  PGPASSWORD="$DB_PASSWORD" psql -h postgres -U "$DB_USER" "$@"
}

# `npm run integrate` passes these from .devcontainer/.env to the services,
# which refuse to start without them; fail early with a clear message instead.
require_integration_env() {
  local name missing=0
  require_db_credentials
  for name in JWT_PRIVATE_KEY JWT_PUBLIC_KEY INTERNAL_API_KEY; do
    if [ -z "$(dotenv_value "$name")" ]; then
      echo "error: $name is not set in .devcontainer/.env." >&2
      missing=1
    fi
  done
  if [ "$missing" -ne 0 ]; then
    echo "  Run: npm run keys:generate" >&2
    exit 1
  fi
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "error: 'docker' CLI not found in this dev container." >&2
    echo "  This repo relies on the 'docker-outside-of-docker' devcontainer" >&2
    echo "  feature to reach the host Docker daemon from in here. Rebuild the" >&2
    echo "  dev container (Dev Containers: Rebuild Container) to pick it up," >&2
    echo "  then try again." >&2
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "error: found the 'docker' CLI but cannot reach the Docker daemon." >&2
    echo "  Check that /var/run/docker.sock is mounted into this container" >&2
    echo "  (docker-outside-of-docker feature) and that the daemon is running" >&2
    echo "  on the host." >&2
    exit 1
  fi
}

# Resolve the docker compose project name for this devcontainer setup by
# asking the daemon about our own container, rather than hardcoding a name
# (the project name VS Code picks depends on the parent folder's name, so a
# hardcoded value would break for anyone who clones this repo into a
# differently-named directory).
compose_project_name() {
  local self_id project
  self_id="$(hostname)"
  project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$self_id" 2>/dev/null || true)"
  if [ -z "$project" ]; then
    echo "error: could not determine the docker compose project name for" >&2
    echo "  this devcontainer (docker inspect on our own container id" >&2
    echo "  '$self_id' returned nothing). Are we really running inside the" >&2
    echo "  devcontainer described by $COMPOSE_FILE?" >&2
    exit 1
  fi
  echo "$project"
}

# Never pass --build for postgres from these scripts: its image is built by
# VS Code (on the host) during "Rebuild Container", and a build from in here
# can produce a slightly different image (e.g. file permission bits differ
# across the Windows/Linux boundary), which makes compose recreate the
# postgres container. `compose up -d postgres` reuses the existing image.
#
# Run `docker compose` scoped to this devcontainer's project + compose file.
# Always pass the service name(s) you mean to affect (e.g. `compose up -d
# postgres`) -- see the warning above about project-wide `down`.
compose() {
  docker compose -p "$(compose_project_name)" -f "$COMPOSE_FILE" "$@"
}

# `compose` with the integration profile enabled. Still pass service names.
integration_compose() {
  compose --profile integration "$@"
}

# Block until postgres is accepting connections on the given database.
# Usage: wait_for_postgres [database]  (defaults to the maintenance db)
wait_for_postgres() {
  local db="${1:-postgres}"
  local attempts=0
  require_db_credentials
  until dev_psql -d "$db" -tAc 'select 1' >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 60 ]; then
      echo "error: postgres did not become ready after ${attempts}s." >&2
      exit 1
    fi
    sleep 1
  done
}

# Drop and recreate a database, run initdb.sql against it (extensions and
# database settings only), then apply every service's schema migrations
# (see migrate_database), leaving it in a clean, freshly-initialized state.
# Postgres must already be accepting connections (see wait_for_postgres).
# The services also apply their own migrations when they start; doing it
# here as well means a running service whose container isn't recreated finds
# its tables again.
# Usage: recreate_database <name>
recreate_database() {
  local db="$1"
  dev_psql -d postgres -v ON_ERROR_STOP=1 -q \
    -c "DROP DATABASE IF EXISTS \"$db\" WITH (FORCE);" \
    -c "CREATE DATABASE \"$db\" OWNER \"$DB_USER\";"
  dev_psql -d "$db" -v ON_ERROR_STOP=1 -q \
    -f /workspace/.devcontainer/initdb.sql
  migrate_database "$db"
}

# Create a database only if it doesn't exist yet, run initdb.sql against it
# (idempotent: CREATE EXTENSION IF NOT EXISTS, database settings), then apply
# any pending migrations. Unlike recreate_database, existing data is kept.
# Usage: ensure_database <name>
ensure_database() {
  local db="$1"
  if [ "$(dev_psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'")" != "1" ]; then
    dev_psql -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$db\" OWNER \"$DB_USER\";"
    echo "    (created $db)"
  fi
  dev_psql -d "$db" -v ON_ERROR_STOP=1 -q -f /workspace/.devcontainer/initdb.sql
  migrate_database "$db"
}

# Apply every service's pending migrations to a database, each into its own
# schema (auth, search, cart, checkout), as `npm run db:migrate` does.
# Usage: migrate_database <name>
migrate_database() {
  local db="$1"
  PGHOST=postgres PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGDATABASE="$db" \
    node /workspace/.devcontainer/scripts/db-migrate.mjs up
}

# Print each integration service's /health and /ready, as seen from the dev
# container (which shares the compose network, so service names resolve).
# Returns non-zero if any service is not both live and ready.
print_integration_status() {
  local svc health ready ok=0
  printf '  %-16s %-8s %s\n' SERVICE HEALTH READY
  for svc in "${INTEGRATION_SERVICES[@]}"; do
    health="$(curl -s -m 3 "http://$svc:3000/health" || true)"
    ready="$(curl -s -m 3 "http://$svc:3000/ready" || true)"
    printf '  %-16s %-8s %s\n' "$svc" "${health:-(none)}" "${ready:-(none)}"
    if [ "$health" != "ok" ] || [ "$ready" != "up" ]; then ok=1; fi
  done
  return "$ok"
}
