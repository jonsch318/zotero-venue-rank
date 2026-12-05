#!/usr/bin/env bash
#
# Re-download the raw ranking sources into data-sources/.
# Run this when a new edition of a list comes out, then `./build.sh`.
#
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data-sources
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

case "${1:-}" in
  ""|--local-data) ;;
  *) echo "Usage: $0 [--local-data]" >&2; exit 1 ;;
esac

echo "==> Norwegian Register journal and series levels"
curl -fsSL -o "$TMP/norwegian.csv" \
  "https://kanalregister.hkdir.no/publiseringskanaler/csvliste/tidsskrift?request_locale=en"

echo "==> OpenAccept conference acceptance rates"
OPENACCEPT_REVISION="${OPENACCEPT_REVISION:-e54206c8f83a9cdabbd1d2fbe90278d5b772c913}"
curl -fsSL -o "$TMP/openaccept.zip" \
  "https://codeload.github.com/OpenAccept/openaccept-metadata/zip/$OPENACCEPT_REVISION"
python3 tools/prepare-extra-sources.py "$TMP/norwegian.csv" "$TMP/openaccept.zip" \
  "${NORWEGIAN_YEAR:-$(date +%Y)}"

if [[ "${1:-}" != --local-data ]]; then
  echo "Public snapshots refreshed. Run ./build.sh to rebuild the plugin."
  exit 0
fi

# --- CORE (portal.core.edu.au) --------------------------------------------
# The portal's own CSV export. Change the `source=` values to pick a different
# edition (e.g. CORE2023 for conferences); `source=all` returns every edition
# at once, which mixes conflicting ranks and is not recommended.
CORE_CONF_EDITION="${CORE_CONF_EDITION:-ICORE2026}"
CORE_JNL_EDITION="${CORE_JNL_EDITION:-CORE2020}"

echo "==> CORE conferences ($CORE_CONF_EDITION)"
curl -fsS -o data-sources/core-conferences.csv \
  "https://portal.core.edu.au/conf-ranks/?search=&by=all&source=${CORE_CONF_EDITION}&sort=atitle&page=1&do=Export"

echo "==> CORE journals ($CORE_JNL_EDITION)"
curl -fsS -o data-sources/core-journals.csv \
  "https://portal.core.edu.au/jnl-ranks/?search=&by=all&source=${CORE_JNL_EDITION}&sort=atitle&page=1&do=Export"

# --- CCF recommended list --------------------------------------------------
# Structured extraction of the official CCF catalogue PDF (7th edition).
echo "==> CCF catalogue"
curl -fsSL -o data-sources/ccf-catalog.json \
  "https://raw.githubusercontent.com/0xca1x/ccf-catalog-analysis/HEAD/data/processed/ccf_catalog_2026_03_full.json"

# --- ccf-deadlines: acronyms, DBLP keys and acceptance rates ---------------
echo "==> ccf-deadlines (acronyms + acceptance rates)"
curl -fsSL -o "$TMP/ccf-deadlines.zip" \
  "https://github.com/ccfddl/ccf-deadlines/archive/refs/heads/main.zip"
unzip -qo "$TMP/ccf-deadlines.zip" -d "$TMP"

python3 - "$TMP" <<'INNER'
import re, json, glob, os, sys

root = os.path.join(sys.argv[1], "ccf-deadlines-main")


def field(block, key):
    hit = re.search(r"^[\s-]{0,6}%s:\s*(.+?)\s*$" % key, block, re.M)
    return hit.group(1).strip().strip("'\"") if hit else ""


def blocks(text):
    for block in re.split(r"\n(?=-\s*title:)", text):
        if re.match(r"\s*-\s*title:", block):
            yield block


# conference/*/*.yml -- acronym, full name, DBLP key, ranks
out = []
for f in sorted(glob.glob(os.path.join(root, "conference", "*", "*.yml"))):
    if f.endswith("types.yml"):
        continue
    for block in blocks(open(f, encoding="utf-8").read()):
        e = {"acronym": field(block, "title"), "name": field(block, "description"),
             "sub": field(block, "sub"), "dblp": field(block, "dblp")}
        rank = re.search(r"rank:\s*\n((?:\s+\w+:\s*\S+\s*\n)+)", block)
        if rank:
            for k, v in re.findall(r"(\w+):\s*(\S+)", rank.group(1)):
                e[k] = v.strip("'\"")
        if e["acronym"]:
            out.append(e)
json.dump(out, open("data-sources/ccf-deadlines.json", "w", encoding="utf-8"),
          ensure_ascii=False, indent=0)
print("    %d conference entries" % len(out))

# accept_rates/*/*.yml -- keyed by the same acronym
names = {e["acronym"]: e["name"] for e in out}
rates = []
for f in sorted(glob.glob(os.path.join(root, "accept_rates", "*", "*.yml"))):
    for block in blocks(open(f, encoding="utf-8").read()):
        acronym = field(block, "title")
        years = []
        for entry in re.split(r"\n\s+-\s+year:", block)[1:]:
            year = entry.strip().split("\n")[0].strip()
            submitted, accepted = field(entry, "submitted"), field(entry, "accepted")
            if year.isdigit() and submitted.isdigit() and accepted.isdigit():
                years.append({"year": int(year), "submitted": int(submitted),
                              "accepted": int(accepted), "source": field(entry, "source")})
        if acronym and years:
            rates.append({"acronym": acronym, "name": names.get(acronym, ""), "years": years})
json.dump(rates, open("data-sources/ccf-accept-rates.json", "w", encoding="utf-8"),
          ensure_ascii=False, indent=0)
print("    %d conferences with acceptance rates" % len(rates))
INNER

# --- csconferences: acceptance rates back to 1986 --------------------------
echo "==> csconferences acceptance rates"
curl -fsSL -o data-sources/csconferences.csv \
  "https://raw.githubusercontent.com/emeryberger/csconferences/main/csconferences.csv"

# --- SCImago (manual) ------------------------------------------------------
# scimagojr.com serves its CSV export behind a bot challenge, so it cannot be
# refreshed from a script. To update it by hand:
#   1. open https://www.scimagojr.com/journalrank.php
#   2. click the "Download data" link (a semicolon-separated CSV)
#   3. save it as data-sources/scimagojr <year>.csv
#   4. set the sjr.file and sjr.edition values in build-config.js
if ls data-sources/scimagojr\ *.csv >/dev/null 2>&1; then
  echo "==> SCImago: keeping $(ls data-sources/scimagojr\ *.csv | head -1) (manual download)"
else
  echo "==> SCImago: no export found -- see the comment in this script to add one"
fi

echo
echo "Sources refreshed. Run ./build.sh --local-data for a private build."
