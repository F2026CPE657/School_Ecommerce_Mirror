#!/usr/bin/env bash
# bash k8s/reset-db.sh -- empties the cluster's database and re-runs
# .devcontainer/initdb.sql, without redeploying anything. `bash k8s/up.sh`
# already does this on every run unless given --keep-db.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_tools
require_cluster

echo "==> Resetting the database from .devcontainer/initdb.sql..."
reset_database
echo "==> Done."
