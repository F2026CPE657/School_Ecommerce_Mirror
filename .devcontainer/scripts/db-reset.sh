#!/usr/bin/env bash
# npm run db:reset -- resets devdb to a clean, freshly-initialized state.
#
# Note: this resets the DATABASE, not the volume. We drop and recreate the
# `devdb` database via SQL rather than wiping the postgres-data volume and
# restarting the container -- it's equivalent in effect (initdb.sql runs
# against an empty devdb either way) and much faster, since it avoids a full
# postgres re-init. If you actually need a true volume wipe (e.g. testing the
# container's first-boot behavior), that's still a manual escape hatch:
#   npm run db:down
#   docker volume rm <project>_postgres-data
#   npm run db:up   # postgres will re-run initdb.sql itself on first boot,
#                    # since it is baked into the image (postgres.Dockerfile)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker

echo "==> Ensuring postgres container is up..."
compose up -d --build postgres

echo "==> Waiting for postgres to accept connections..."
wait_for_postgres

echo "==> Dropping and recreating devdb..."
PGPASSWORD=devpassword psql -h postgres -U devuser -d postgres -v ON_ERROR_STOP=1 \
  -c 'DROP DATABASE IF EXISTS devdb WITH (FORCE);' \
  -c 'CREATE DATABASE devdb OWNER devuser;'

echo "==> Running initdb.sql against devdb..."
PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -v ON_ERROR_STOP=1 -f ../initdb.sql

echo "==> devdb reset complete."
