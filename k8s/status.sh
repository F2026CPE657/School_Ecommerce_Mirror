#!/usr/bin/env bash
# bash k8s/status.sh -- shows the pods, and every service's /health and
# /ready as seen by the gateway.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_tools
require_cluster
print_status
