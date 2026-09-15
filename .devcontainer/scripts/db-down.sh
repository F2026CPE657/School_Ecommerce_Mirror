#!/usr/bin/env bash
# npm run db:down -- takes the postgres container down (stops it; the data
# volume is left intact). Does NOT run `docker compose down`, since that
# would tear down the whole project -- including the dev container this
# script runs in. See lib.sh for details.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
source ./lib.sh

require_docker

echo "==> Stopping postgres container..."
compose stop postgres

echo "==> postgres is down."
