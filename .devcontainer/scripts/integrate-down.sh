#!/usr/bin/env bash
# npm run integrate:down -- stops and removes the dev deployment's containers.
# Leaves postgres (and integrationdb, for inspecting after a run) and the dev
# container running. Scoped to the integration services by name; see the
# warning in lib.sh about project-wide `down`.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker

echo "==> Stopping and removing: ${INTEGRATION_SERVICES[*]}..."
integration_compose rm --stop --force "${INTEGRATION_SERVICES[@]}"

echo "==> Dev deployment is down."
