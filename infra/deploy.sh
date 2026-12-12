#!/usr/bin/env bash
set -euo pipefail

# Short wrapper so Cloud Shell pastes never line-wrap:
#   bash infra/deploy.sh jthreet@49caliber.com
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ $# -ge 1 && "$1" != --* ]]; then
  EMAIL_ARG="$1"
  shift
  exec bash "${SCRIPT_DIR}/scripts/deploy-cloudshell.sh" --email "${EMAIL_ARG}" "$@"
else
  exec bash "${SCRIPT_DIR}/scripts/deploy-cloudshell.sh" "$@"
fi
