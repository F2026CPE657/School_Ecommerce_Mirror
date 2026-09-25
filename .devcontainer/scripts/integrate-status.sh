#!/usr/bin/env bash
# npm run integrate:status -- shows the dev deployment's containers and each
# service's /health and /ready.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker

integration_compose ps "${INTEGRATION_SERVICES[@]}"
echo
print_integration_status
