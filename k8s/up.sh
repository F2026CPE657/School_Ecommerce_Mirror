#!/usr/bin/env bash
# bash k8s/up.sh [--keep-db] -- builds the seven images and deploys them to a
# local kind cluster, creating the cluster if it doesn't exist yet. Safe to
# re-run after code changes: it rebuilds, redeploys, and resets the database.
#
#   --keep-db   don't reset the database (keep whatever data is in it)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

keep_db=0
for arg in "$@"; do
  case "$arg" in
    --keep-db) keep_db=1 ;;
    *) echo "usage: bash k8s/up.sh [--keep-db]" >&2; exit 2 ;;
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

echo "==> Building images..."
images=()
for svc in "${SERVICES[@]}"; do
  echo "    ecommerce/$svc:$IMAGE_TAG"
  docker build -q --build-arg SERVICE="$svc" -t "ecommerce/$svc:$IMAGE_TAG" "$REPO_ROOT" >/dev/null
  images+=("ecommerce/$svc:$IMAGE_TAG")
done
echo "    ecommerce/database:$IMAGE_TAG"
db_image_before="$(docker image inspect -f '{{.Id}}' "ecommerce/database:$IMAGE_TAG" 2>/dev/null || true)"
docker build -q -t "ecommerce/database:$IMAGE_TAG" \
  -f "$REPO_ROOT/.devcontainer/postgres.Dockerfile" "$REPO_ROOT/.devcontainer" >/dev/null
db_image_after="$(docker image inspect -f '{{.Id}}' "ecommerce/database:$IMAGE_TAG")"
images+=("ecommerce/database:$IMAGE_TAG")

# The cluster can't see images in Docker's local store; copy them into the
# node. (kind skips any that are already there unchanged.)
echo "==> Loading images into the cluster..."
kind load docker-image --name "$CLUSTER_NAME" "${images[@]}"

# The database password, JWT keys, and internal API key: generated here on
# the first deploy, never committed (see ensure_secrets in lib.sh).
ensure_secrets

echo "==> Applying manifests..."
k apply -k "$K8S_DIR/base"

# The image tags never change, so `apply` alone doesn't notice new image
# contents. Restarting makes the pods start again from the freshly loaded
# images. Skipped for a new cluster, whose pods are already new. The database
# only restarts when its image changed, to avoid needless downtime.
if [ "$new_cluster" -eq 0 ]; then
  echo "==> Restarting pods to pick up the new images..."
  k rollout restart deployment "${SERVICES[@]}"
  if [ "$db_image_before" != "$db_image_after" ]; then
    k rollout restart statefulset postgres
  fi
fi

echo "==> Waiting for the database..."
k rollout status statefulset postgres --timeout=180s

if [ "$keep_db" -eq 0 ]; then
  echo "==> Resetting the database (initdb.sql, then each service's migrations)..."
  reset_database
fi

echo "==> Waiting for the services..."
for svc in "${SERVICES[@]}"; do
  k rollout status deployment "$svc" --timeout=180s
done

echo "==> Status:"
if ! print_status; then
  echo "error: not every service is healthy. See k8s/README.md (Troubleshooting)." >&2
  exit 1
fi

echo
echo "==> Deployed. Storefront: $GATEWAY_URL/   API: $GATEWAY_URL/api"
echo "    Status:        bash k8s/status.sh"
echo "    Reset the db:  bash k8s/reset-db.sh"
echo "    Tear down:     bash k8s/down.sh"
