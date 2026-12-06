#!/usr/bin/env bash
# Compatibility entry point for refreshing ranking sources.
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  --local-data) shift; exec python3 setup-rankings.py "$@" ;;
  "") exec python3 tools/prepare-extra-sources.py ;;
  *) echo "Usage: $0 [--local-data]" >&2; exit 1 ;;
esac
