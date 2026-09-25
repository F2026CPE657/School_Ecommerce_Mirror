#!/usr/bin/env bash
# npm run db:up -- brings the postgres container up (no-op if already up).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker

echo "==> Starting postgres container..."
compose up -d --build postgres

echo "==> Waiting for postgres to accept connections..."
wait_for_postgres

echo "==> postgres is up."
