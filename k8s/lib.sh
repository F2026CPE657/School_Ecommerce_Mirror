#!/usr/bin/env bash
# Shared helpers for the k8s/*.sh scripts. These run on the laptop itself
# (Git Bash on Windows, or a terminal on macOS/Linux), not in the dev container.

set -euo pipefail

# Git Bash rewrites arguments that look like Unix paths (e.g. "/ready") into
# Windows paths before passing them to .exe programs, which breaks commands
# that run inside containers. Turn that off; harmless elsewhere.
export MSYS_NO_PATHCONV=1


# With that off, paths we hand to Windows programs (kind.exe, docker.exe) must
# already be Windows-style. Git Bash's `pwd -W` gives D:/... (which bash
# understands too); elsewhere plain `pwd` is right.
abs_dir() {
  (cd "$1" && { pwd -W 2>/dev/null || pwd; })
}

K8S_DIR="$(abs_dir "$(dirname "${BASH_SOURCE[0]}")")"
REPO_ROOT="$(abs_dir "$K8S_DIR/..")"

# Must match `name:` in kind-config.yaml. kind names the kubectl context
# "kind-<cluster name>".
CLUSTER_NAME="ecommerce"
KUBE_CONTEXT="kind-$CLUSTER_NAME"
NAMESPACE="ecommerce"

# Tag for every image; must match the `image:` lines in the manifests.
IMAGE_TAG="kind"
# The services built from the root Dockerfile (folder names under services/).
SERVICES=(gateway auth product-search cart checkout)

GATEWAY_URL="http://localhost:8081"

# kubectl, always against this cluster and namespace, so these scripts can
# never touch some other cluster that happens to be the current context.
k() {
  kubectl --context "$KUBE_CONTEXT" --namespace "$NAMESPACE" "$@"
}

require_tools() {
  local tool missing=0
  for tool in docker kind kubectl; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "error: '$tool' not found on PATH. See k8s/README.md (Prerequisites)." >&2
      missing=1
    fi
  done
  [ "$missing" -eq 0 ] || exit 1
  if ! docker info >/dev/null 2>&1; then
    echo "error: can't reach Docker. Is Docker Desktop running?" >&2
    exit 1
  fi
}

cluster_exists() {
  kind get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME"
}

require_cluster() {
  if ! cluster_exists; then
    echo "error: the '$CLUSTER_NAME' kind cluster doesn't exist. Start it with: bash k8s/up.sh" >&2
    exit 1
  fi
}

# Empties the database and re-runs .devcontainer/initdb.sql (the copy in the
# repo, so edits apply without rebuilding the database image). Drops the
# schema rather than the database so the services' open connections survive.
# Runs as one transaction: on any error, nothing changes.
reset_database() {
  { echo 'SET client_min_messages = warning;'
    echo 'DROP SCHEMA public CASCADE;'
    echo 'CREATE SCHEMA public;'
    cat "$REPO_ROOT/.devcontainer/initdb.sql"
  } | k exec -i postgres-0 -- sh -c \
      'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q --single-transaction -f -'
}

# Prints the pods, then the gateway's view of every service. Returns non-zero
# if the gateway isn't reachable or reports a service as unhealthy.
print_status() {
  echo "--- pods"
  k get pods -o wide
  echo
  echo "--- $GATEWAY_URL/health/services"
  local body
  if ! body="$(curl -s -m 5 --fail-with-body "$GATEWAY_URL/health/services")"; then
    echo "${body:-(gateway not reachable)}"
    return 1
  fi
  echo "$body"
}

# Create the jwt-keys Secret (the Auth Service's RS256 key pair) if the
# cluster doesn't have one yet. Auth signs access tokens with the private key;
# Cart and Checkout verify them with the public one. Generated per cluster and
# never written to the repo; deleting the cluster (down.sh) discards it.
ensure_jwt_keys() {
  k apply -f "$K8S_DIR/base/namespace.yaml" >/dev/null
  if k get secret jwt-keys >/dev/null 2>&1; then
    echo "    jwt-keys already exists, left unchanged"
    return
  fi
  if ! command -v openssl >/dev/null 2>&1; then
    echo "warning: 'openssl' not found; skipping jwt-keys. Auth will use a throwaway key pair" >&2
    echo "  and Cart and Checkout will reject every access token." >&2
    return
  fi
  local dir
  # A Windows path under Git Bash, since kubectl reads it (see abs_dir).
  dir="$(abs_dir "$(mktemp -d)")"
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$dir/private.pem" 2>/dev/null
  openssl pkey -in "$dir/private.pem" -pubout -out "$dir/public.pem"
  k create secret generic jwt-keys \
    --from-file=JWT_PRIVATE_KEY="$dir/private.pem" \
    --from-file=JWT_PUBLIC_KEY="$dir/public.pem" >/dev/null
  rm -rf "$dir"
  echo "    created jwt-keys"
}
