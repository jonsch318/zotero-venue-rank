#!/usr/bin/env bash
# Rebuild the ranking data and package the plugin as an installable .xpi.
set -euo pipefail
cd "$(dirname "$0")"

VERSION=$(node -p "require('./addon/manifest.json').version")
output_dir=build
package_name=venue-ranking

check_release_data() {
  git ls-files -z -- data-sources addon/data build | node tools/release-data.js
}

case "${1:-}" in
  "") ;;
  --check-release-data)
    check_release_data
    exit
    ;;
  --local-data)
    output_dir=build/local
    package_name=venue-ranking-local
    ;;
  *) echo "Usage: $0 [--local-data|--check-release-data]" >&2; exit 1 ;;
esac
OUT="$output_dir/$package_name-${VERSION}.xpi"

if [[ -n "${RELEASE_REPOSITORY_URL:-}" || -n "${RELEASE_TAG:-}" ]]; then
  if [[ "$output_dir" != build ]]; then
    echo "GitHub releases require the public data build." >&2
    exit 1
  fi
  if [[ "${RELEASE_REPOSITORY_URL:-}" != https://* ||
        ! "${RELEASE_TAG:-}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ||
        "$RELEASE_TAG" != "v$VERSION" ]]; then
    echo "Expected an HTTPS release repository and tag v$VERSION." >&2
    exit 1
  fi
  check_release_data
fi

echo "==> checking manifest"
node tools/check-manifest.js

if [[ "$output_dir" == build/local ]]; then
  echo "==> setting up local data"
  ./setup-rankings.sh --missing-only
fi

mkdir -p "$output_dir"
stage=$(mktemp -d build/package.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
export VENUE_RANKING_DATA_FILE="$PWD/$stage/data/rankings.js"

echo "==> compiling bundled ranking data"
node tools/build-data.js

echo "==> running matcher tests"
node tools/test-matching.js

echo "==> running plugin smoke tests"
node tools/test-plugin.js | tail -3
node tools/test-data-loading.js

echo "==> packaging"
cp -R addon/content addon/locale "$stage/"
cp addon/bootstrap.js addon/manifest.json addon/prefs.js addon/DATA-LICENSES.md LICENSE "$stage/"
node tools/release-data.js "$VENUE_RANKING_DATA_FILE"

node -e '
const fs = require("fs");
const filename = process.argv[1];
const m = JSON.parse(fs.readFileSync(filename, "utf8"));
if (process.argv[3] === "venue-ranking-local") {
  m.name += " (Local Data)";
  fs.writeFileSync(filename, JSON.stringify(m, null, "\t") + "\n");
  process.exit(0);
}
const z = m.applications.zotero;
let assetBase = new URL(".", z.update_url);
if (process.env.RELEASE_REPOSITORY_URL) {
  const repo = new URL(process.env.RELEASE_REPOSITORY_URL.replace(/\/?$/, "/"));
  m.homepage_url = repo.href;
  z.update_url = new URL("releases/latest/download/update.json", repo).href;
  assetBase = new URL(`releases/download/${process.env.RELEASE_TAG}/`, repo);
  fs.writeFileSync(filename, JSON.stringify(m, null, "\t") + "\n");
}
fs.writeFileSync(process.argv[2], JSON.stringify({
  addons: {
    [z.id]: {
      updates: [{
        version: m.version,
        update_link: new URL(`venue-ranking-${m.version}.xpi`, assetBase).href,
        applications: { zotero: {
          strict_min_version: z.strict_min_version,
          strict_max_version: z.strict_max_version
        } }
      }]
    }
  }
}, null, 2) + "\n");
' "$stage/manifest.json" "$output_dir/update.json" "$package_name"

rm -f "$OUT"
( cd "$stage" && zip -qr -X "../../$OUT" . -x '.*' -x '*/.*' )

echo
echo "built $OUT ($(du -h "$OUT" | cut -f1))"
echo "Install in Zotero: Tools -> Add-ons -> gear icon -> Install Add-on From File…"
