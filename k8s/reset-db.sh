#!/usr/bin/env bash
# bash k8s/reset-db.sh -- empties the cluster's database, re-runs
# .devcontainer/initdb.sql, and restarts the services that own a schema so
# they re-apply their migrations, without redeploying anything. `bash
# k8s/up.sh` already does this on every run unless given --keep-db.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_tools
require_cluster

echo "==> Resetting the database (initdb.sql, then each service's migrations)..."
reset_database
for svc in "${SCHEMA_SERVICES[@]}"; do
  k rollout status deployment "$svc" --timeout=180s
done
echo "==> Done."
