#!/usr/bin/env bash
# Convenience launcher for the portable ranking installer.
set -euo pipefail

if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  installer="$(dirname "${BASH_SOURCE[0]}")/setup-rankings.py"
  if [[ -f "$installer" ]]; then
    exec python3 "$installer" "$@"
  fi
fi

temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
curl -fsSL "https://github.com/jonsch318/zotero-venue-rank/releases/latest/download/setup-rankings.py" \
  -o "$temp/setup-rankings.py"
python3 "$temp/setup-rankings.py" "$@"
