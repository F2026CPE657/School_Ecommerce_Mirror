#!/usr/bin/env bash
# npm run integrate -- starts the local dev deployment: every service in its
# own container (the "integration" profile in docker-compose.yml), talking to
# a freshly recreated integrationdb. Safe to re-run: it rebuilds changed
# images, recreates changed containers, and resets integrationdb each time.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker

echo "==> Ensuring the JWT signing key pair exists..."
# The Auth Service signs access tokens with the private key, and Cart and
# Checkout verify them with the public one (docker-compose.yml reads both from
# .devcontainer/.env). Leaves existing keys alone.
node /workspace/.devcontainer/scripts/generate-jwt-keys.mjs

echo "==> Ensuring postgres container is up..."
compose up -d postgres

echo "==> Waiting for postgres to accept connections..."
wait_for_postgres

echo "==> Recreating $INTEGRATION_DB from initdb.sql..."
recreate_database "$INTEGRATION_DB"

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
echo "    From the host:          http://localhost:8080"
echo "    Stop it with:           npm run integrate:down"
