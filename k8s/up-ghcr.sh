#!/usr/bin/env bash
# bash k8s/up-ghcr.sh [--keep-db] -- deploys the images published to GHCR (by
# the "Publish images" GitHub workflow) to the local kind cluster, creating
# the cluster if it doesn't exist yet. Like up.sh, but nothing is built: the
# cluster pulls the tags set in overlays/ghcr/kustomization.yaml ("latest"
# unless changed there). Re-run it to pick up newly published images.
#
#   --keep-db   don't reset the database (keep whatever data is in it)
#
# The packages are private, so the cluster needs a pull secret. The first run
# asks for your GitHub username and a classic personal access token with the
# read:packages scope, or reads them from GHCR_USER and GHCR_TOKEN. See
# k8s/README.md ("Running the Published Images").
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

PULL_SECRET="ghcr-pull"

keep_db=0
for arg in "$@"; do
  case "$arg" in
    --keep-db) keep_db=1 ;;
    *) echo "usage: bash k8s/up-ghcr.sh [--keep-db]" >&2; exit 2 ;;
  esac
done

require_tools

if cluster_exists; then
  echo "==> Reusing the '$CLUSTER_NAME' kind cluster."
  new_cluster=0
else
  echo "==> Creating the '$CLUSTER_NAME' kind cluster (the first time downloads the node image)..."
  kind create cluster --config "$K8S_DIR/kind-config.yaml"
  new_cluster=1
fi

# The secret lives in the namespace, so the namespace has to exist first.
kubectl --context "$KUBE_CONTEXT" apply -f "$K8S_DIR/base/namespace.yaml" >/dev/null

# Created once per cluster and kept out of git. down.sh deletes the cluster,
# and the secret with it, so the next run asks again.
if ! k get secret "$PULL_SECRET" >/dev/null 2>&1; then
  echo "==> Creating the '$PULL_SECRET' secret so the cluster can pull from ghcr.io."
  user="${GHCR_USER:-}"
  token="${GHCR_TOKEN:-}"
  [ -n "$user" ] || read -rp "    GitHub username: " user
  [ -n "$token" ] || { read -rsp "    Personal access token (classic, read:packages): " token; echo; }
  k create secret docker-registry "$PULL_SECRET" \
    --docker-server=ghcr.io --docker-username="$user" --docker-password="$token" >/dev/null
fi

# The database password, JWT keys, and internal API key: generated here on
# the first deploy, never committed (see ensure_secrets in lib.sh).
ensure_secrets

echo "==> Applying manifests (GHCR images)..."
k apply -k "$K8S_DIR/overlays/ghcr"

# "latest" never changes name, so `apply` alone doesn't notice a newer image.
# Restarting starts new pods, which re-check the registry (imagePullPolicy:
# Always) and only download what changed. Skipped for a new cluster, whose
# pods are already new.
if [ "$new_cluster" -eq 0 ]; then
  echo "==> Restarting pods to pick up newly published images..."
  k rollout restart deployment "${SERVICES[@]}"
  k rollout restart statefulset postgres
fi

echo "==> Waiting for the database..."
k rollout status statefulset postgres --timeout=300s

if [ "$keep_db" -eq 0 ]; then
  echo "==> Resetting the database (initdb.sql, then each service's migrations)..."
  reset_database
fi

echo "==> Waiting for the services..."
for svc in "${SERVICES[@]}"; do
  k rollout status deployment "$svc" --timeout=300s
done

echo "==> Status:"
if ! print_status; then
  echo "error: not every service is healthy. See k8s/README.md (Troubleshooting)." >&2
  exit 1
fi

echo
echo "==> Deployed from GHCR. Gateway: $GATEWAY_URL"
echo "    Status:        bash k8s/status.sh"
echo "    Reset the db:  bash k8s/reset-db.sh"
echo "    Tear down:     bash k8s/down.sh"
