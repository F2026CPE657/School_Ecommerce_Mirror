#!/usr/bin/env bash
# npm run integrate:logs [-- <service>...] -- follows the dev deployment's
# logs; all services by default, or just the ones named.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker

if [ "$#" -eq 0 ]; then set -- "${INTEGRATION_SERVICES[@]}"; fi
integration_compose logs --follow --tail 50 "$@"
