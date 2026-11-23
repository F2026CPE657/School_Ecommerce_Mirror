#!/usr/bin/env bash
# npm run integrate -- starts the local dev deployment: every service in its
# own container (the "integration" profile in docker-compose.yml), talking to
# a freshly recreated integrationdb. Safe to re-run: it rebuilds changed
# images, recreates changed containers, and resets integrationdb each time.
#
# --keep-data (npm run integrate:keep): keep integrationdb and its data
# (accounts, carts, orders); it's only created if missing, and new
# migrations are applied. A change to a migration that already ran needs
# the reset of a plain `npm run integrate`.
set -euo pipefail

KEEP_DATA=false
for arg in "$@"; do
  case "$arg" in
    --keep-data) KEEP_DATA=true ;;
    *) echo "error: unknown option: $arg (expected --keep-data)" >&2; exit 2 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker
# The services refuse to start without their keys and credentials.
require_integration_env

echo "==> Ensuring postgres container is up..."
compose up -d postgres

echo "==> Waiting for postgres to accept connections..."
wait_for_postgres

if [ "$KEEP_DATA" = true ]; then
  echo "==> Keeping $INTEGRATION_DB's data; applying any new migrations..."
  ensure_database "$INTEGRATION_DB"
else
  echo "==> Recreating $INTEGRATION_DB from initdb.sql and the services' migrations..."
  recreate_database "$INTEGRATION_DB"
fi

echo "==> Building and starting: ${INTEGRATION_SERVICES[*]}..."
# --wait blocks until every container's HEALTHCHECK passes (or fails).
# --no-deps: postgres is handled above; don't let this build or recreate it.
if ! integration_compose up -d --build --no-deps --wait --wait-timeout 120 "${INTEGRATION_SERVICES[@]}"; then
  echo "error: some containers failed to start or become healthy. See: npm run integrate:logs" >&2
  exit 1
fi

echo "==> Service status:"
if ! print_integration_status; then
  echo "error: some services are not healthy and ready. See: npm run integrate:logs" >&2
  exit 1
fi

echo "==> Dev deployment is up."
echo "    From the dev container: http://gateway:3000 (and http://auth:3000, ...)"
echo "    From the host:          http://localhost:8080 (the storefront; the API is under /api)"
echo "    Stop it with:           npm run integrate:down"
