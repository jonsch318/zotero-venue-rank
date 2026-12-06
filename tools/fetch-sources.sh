#!/usr/bin/env bash
# Refresh the datasets bundled in public builds.
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  --local-data) shift; exec ./setup-rankings.sh "$@" ;;
  "") ;;
  *) echo "Usage: $0 [--local-data]" >&2; exit 1 ;;
esac

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "==> Norwegian Register journal and series levels"
curl -fsSL -o "$TMP/norwegian.csv" \
  "https://kanalregister.hkdir.no/publiseringskanaler/csvliste/tidsskrift?request_locale=en"

echo "==> OpenAccept conference acceptance rates"
OPENACCEPT_REVISION="${OPENACCEPT_REVISION:-e54206c8f83a9cdabbd1d2fbe90278d5b772c913}"
curl -fsSL -o "$TMP/openaccept.zip" \
  "https://codeload.github.com/OpenAccept/openaccept-metadata/zip/$OPENACCEPT_REVISION"
python3 tools/prepare-extra-sources.py "$TMP/norwegian.csv" "$TMP/openaccept.zip" \
  "${NORWEGIAN_YEAR:-$(date +%Y)}"
echo "Public snapshots refreshed. Run ./build.sh to rebuild the plugin."
