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
SERVICES=(gateway auth product-search cart checkout web)

GATEWAY_URL="http://localhost:8081"

# kubectl, always against this cluster and namespace, so these scripts can
# never touch some other cluster that happens to be the current context.
k() {
  kubectl --context "$KUBE_CONTEXT" --namespace "$NAMESPACE" "$@"
}

require_tools() {
  local tool missing=0
  for tool in docker kind kubectl openssl; do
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

# Creates the namespace and the cluster's secrets, generating any that don't
# exist yet. Nothing secret is committed to git (SDD v1.2 §2.3, §4.5.2):
#   database-credentials  PGPASSWORD for Postgres and every service
#   service-keys          JWT_PUBLIC_KEY + INTERNAL_API_KEY (auth, product-search,
#                         cart, checkout)
#   auth-signing-key      JWT_PRIVATE_KEY (auth only, so the signing key exists
#                         only in the Auth container; TC-SEC-001)
# Any of PGPASSWORD, JWT_PRIVATE_KEY + JWT_PUBLIC_KEY (both or neither), or
# INTERNAL_API_KEY set in the environment is used instead of a random value.
# Existing secrets are kept, since the database volume and issued tokens
# depend on them; down.sh deletes the cluster and the secrets with it. To
# rotate the keys: kubectl delete secret service-keys auth-signing-key -n
# ecommerce, then re-run up.sh.
ensure_secrets() {
  kubectl --context "$KUBE_CONTEXT" apply -f "$K8S_DIR/base/namespace.yaml" >/dev/null

  if ! k get secret database-credentials >/dev/null 2>&1; then
    echo "==> Creating the 'database-credentials' secret."
    create_secret database-credentials       PGPASSWORD "${PGPASSWORD:-$(openssl rand -hex 24)}"
  fi

  if ! k get secret service-keys >/dev/null 2>&1 || ! k get secret auth-signing-key >/dev/null 2>&1; then
    echo "==> Creating the 'service-keys' and 'auth-signing-key' secrets."
    local private_key="${JWT_PRIVATE_KEY:-}" public_key="${JWT_PUBLIC_KEY:-}"
    if [ -z "$private_key" ] || [ -z "$public_key" ]; then
      # The same kind of pair as npm run keys:generate: PKCS#8 + SPKI PEM.
      private_key="$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null)"
      public_key="$(printf '%s\n' "$private_key" | openssl pkey -pubout)"
    fi
    # Replace both together, so the public key always matches the private one.
    k delete secret service-keys auth-signing-key --ignore-not-found >/dev/null
    create_secret auth-signing-key JWT_PRIVATE_KEY "$private_key"
    create_secret service-keys       JWT_PUBLIC_KEY "$public_key"       INTERNAL_API_KEY "${INTERNAL_API_KEY:-$(openssl rand -hex 32)}"
  fi
}

# create_secret <name> <key> <value> [<key> <value> ...]
# Sends the Secret to kubectl on stdin rather than as arguments or temp files,
# so the values never show up in the process list or on disk. They're
# base64-encoded because a PEM spans several lines.
create_secret() {
  local name="$1"; shift
  { printf 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: %s\ntype: Opaque\ndata:\n' "$name"
    while [ "$#" -gt 0 ]; do
      printf '  %s: %s\n' "$1" "$(printf '%s' "$2" | base64 | tr -d '\n')"
      shift 2
    done
  } | k create -f - >/dev/null
}

# The services that own a database schema (SDD v1.2 §2.3) and create it with
# their own migrations when they start.
SCHEMA_SERVICES=(auth product-search cart checkout)

# Empties the database and re-runs .devcontainer/initdb.sql (the copy in the
# repo, so edits apply without rebuilding the database image): drops every
# service's schema (auth, search, cart, checkout, with their
# schema_migrations) and public, which holds only extensions. Drops schemas
# rather than the database so the services' open connections survive. Runs
# as one transaction: on any error, nothing changes. Then restarts the
# schema-owning services, which re-apply their migrations (tables and the
# sample catalog) at startup; `kubectl rollout status` waits for them.
reset_database() {
  { echo 'SET client_min_messages = warning;'
    echo 'DROP SCHEMA IF EXISTS auth, search, cart, checkout CASCADE;'
    echo 'DROP SCHEMA public CASCADE;'
    echo 'CREATE SCHEMA public;'
    cat "$REPO_ROOT/.devcontainer/initdb.sql"
  } | k exec -i postgres-0 -- sh -c \
      'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -q --single-transaction -f -'
  k rollout restart deployment "${SCHEMA_SERVICES[@]}" >/dev/null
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
