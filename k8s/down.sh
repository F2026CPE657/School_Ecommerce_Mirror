#!/usr/bin/env bash
# bash k8s/down.sh -- deletes the kind cluster, and with it everything
# deployed to it, including the database's data. The images stay in Docker,
# so the next `bash k8s/up.sh` only has to create the cluster again.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_tools

if ! cluster_exists; then
  echo "==> The '$CLUSTER_NAME' kind cluster doesn't exist; nothing to do."
  exit 0
fi

echo "==> Deleting the '$CLUSTER_NAME' kind cluster..."
kind delete cluster --name "$CLUSTER_NAME"
