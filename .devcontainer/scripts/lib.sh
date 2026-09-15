#!/usr/bin/env bash
# Shared helpers for the db:* npm scripts.
#
# These run *inside* the dev container (the "app" service) and talk to the
# HOST Docker daemon to control the sibling "postgres" container, via the
# docker-outside-of-docker devcontainer feature (it bind-mounts the host's
# /var/run/docker.sock and installs the docker CLI here).
#
# IMPORTANT: never run `docker compose down` (project-wide) from these
# scripts. This compose project also contains the "app" service -- i.e. the
# very dev container these scripts run in -- so a project-wide down would
# tear down the container you're working in. Always scope commands to the
# "postgres" service explicitly (up -d postgres / stop postgres / etc).

set -euo pipefail

COMPOSE_FILE="/workspace/.devcontainer/docker-compose.yml"

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "error: 'docker' CLI not found in this dev container." >&2
    echo "  This repo relies on the 'docker-outside-of-docker' devcontainer" >&2
    echo "  feature to reach the host Docker daemon from in here. Rebuild the" >&2
    echo "  dev container (Dev Containers: Rebuild Container) to pick it up," >&2
    echo "  then try again." >&2
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "error: found the 'docker' CLI but cannot reach the Docker daemon." >&2
    echo "  Check that /var/run/docker.sock is mounted into this container" >&2
    echo "  (docker-outside-of-docker feature) and that the daemon is running" >&2
    echo "  on the host." >&2
    exit 1
  fi
}

# Resolve the docker compose project name for this devcontainer setup by
# asking the daemon about our own container, rather than hardcoding a name
# (the project name VS Code picks depends on the parent folder's name, so a
# hardcoded value would break for anyone who clones this repo into a
# differently-named directory).
compose_project_name() {
  local self_id project
  self_id="$(hostname)"
  project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$self_id" 2>/dev/null || true)"
  if [ -z "$project" ]; then
    echo "error: could not determine the docker compose project name for" >&2
    echo "  this devcontainer (docker inspect on our own container id" >&2
    echo "  '$self_id' returned nothing). Are we really running inside the" >&2
    echo "  devcontainer described by $COMPOSE_FILE?" >&2
    exit 1
  fi
  echo "$project"
}

# Run `docker compose` scoped to this devcontainer's project + compose file.
# Always pass the service name(s) you mean to affect (e.g. `compose up -d
# postgres`) -- see the warning above about project-wide `down`.
compose() {
  docker compose -p "$(compose_project_name)" -f "$COMPOSE_FILE" "$@"
}

# Block until postgres is accepting connections on the given database.
# Usage: wait_for_postgres [database]  (defaults to the maintenance db)
wait_for_postgres() {
  local db="${1:-postgres}"
  local attempts=0
  until PGPASSWORD=devpassword psql -h postgres -U devuser -d "$db" -tAc 'select 1' >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 60 ]; then
      echo "error: postgres did not become ready after ${attempts}s." >&2
      exit 1
    fi
    sleep 1
  done
}
