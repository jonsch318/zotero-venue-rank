#!/usr/bin/env bash
# Install or refresh the local source files used by Venue Ranking.
set -euo pipefail

usage() {
  echo "Usage: $0 [--offline | --missing-only] [--scimago 'scimagojr YYYY.csv']"
}
mode=refresh
scimago=
while [[ $# -gt 0 ]]; do
  case "$1" in
    --offline) mode=offline; shift ;;
    --missing-only) mode=missing; shift ;;
    --scimago)
      if [[ $# -lt 2 || ! -f "$2" || ! "${2##*/}" =~ ^scimagojr\ [0-9]{4}\.csv$ ]]; then
        echo "Pass an existing SCImago export named scimagojr YYYY.csv." >&2
        exit 1
      fi
      scimago=$2
      shift 2
      ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done

script_dir=$(cd "$(dirname "$0")" && pwd)
case "${XDG_DATA_HOME:-}" in
  /*) data_home=$XDG_DATA_HOME ;;
  *) data_home=$HOME/.local/share ;;
esac
root=$data_home/zotero-venue-rank
destination=$root/data-sources
mkdir -p "$destination"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

check_source() {
  python3 - "$1" <<'PYTHON'
import csv
import json
import sys
from pathlib import Path


file = Path(sys.argv[1])
with file.open(encoding="utf-8-sig", newline="") as stream:
    if file.name == "ccf-catalog.json":
        rows = json.load(stream)
        valid = isinstance(rows, list) and any(
            row.get("full_name") and row.get("rank") for row in rows
        )
    elif file.name.startswith("scimagojr "):
        rows = csv.reader(stream, delimiter=";")
        valid = {"Title", "SJR Best Quartile"}.issubset(col.strip() for col in next(rows, []))
        valid = valid and bool(next(rows, []))
    else:
        rows = csv.reader(stream)
        first = next(rows, [])
        if file.name == "core-conferences.csv":
            valid = len(first) >= 5 and first[0].strip().isdigit() and bool(first[4].strip())
        else:
            required = {
                "core-journals.csv": {"title", "source", "rank"},
                "csconferences.csv": {"Conference", "Year", "Accepted", "Submitted"},
            }
            valid = required[file.name].issubset(col.strip() for col in first) and bool(next(rows, []))
    if not valid:
        sys.exit(f"Unexpected data in {file.name}")
PYTHON
}

want_download() {
  [[ "$mode" != offline && ( "$mode" != missing || ! -s "$destination/$1" ) ]]
}

publish() {
  local file=$1 input=${2:-"$TMP/$1"} pending
  pending=$(mktemp "$destination/.download.XXXXXX")
  if cp "$input" "$pending" && mv -f "$pending" "$destination/$file"; then
    return
  fi
  rm -f "$pending"
  return 1
}

download() {
  local file=$1 url=$2
  if ! want_download "$file"; then return; fi
  echo "==> $file"
  if curl -fsSL --connect-timeout 5 --max-time 25 -o "$TMP/$file" "$url" &&
    check_source "$TMP/$file"; then
    publish "$file"
  else
    echo "Could not refresh $file. Continuing with available exports." >&2
  fi
}

for input in "$script_dir"/data-sources/core-{conferences,journals}.csv \
  "$script_dir"/data-sources/ccf-{catalog,deadlines,accept-rates}.json \
  "$script_dir"/data-sources/csconferences.csv "$script_dir"/data-sources/scimagojr\ *.csv; do
  if [[ -f "$input" && ! -e "$destination/${input##*/}" ]]; then
    publish "${input##*/}" "$input"
  fi
done

if [[ -n "$scimago" ]]; then
  check_source "$scimago"
  publish "${scimago##*/}" "$scimago"
fi

CORE_CONF_EDITION="${CORE_CONF_EDITION:-ICORE2026}"
CORE_JNL_EDITION="${CORE_JNL_EDITION:-CORE2020}"
download core-conferences.csv \
  "https://portal.core.edu.au/conf-ranks/?search=&by=all&source=${CORE_CONF_EDITION}&sort=atitle&page=1&do=Export"
download core-journals.csv \
  "https://portal.core.edu.au/jnl-ranks/?search=&by=all&source=${CORE_JNL_EDITION}&sort=atitle&page=1&do=Export"
download ccf-catalog.json \
  "https://raw.githubusercontent.com/0xca1x/ccf-catalog-analysis/HEAD/data/processed/ccf_catalog_2026_03_full.json"
download csconferences.csv \
  "https://raw.githubusercontent.com/emeryberger/csconferences/main/csconferences.csv"

extract_ccf_deadlines() {
python3 - "$TMP" <<'INNER'
import json, os, re, sys
from pathlib import PurePosixPath
from zipfile import ZipFile

with ZipFile(os.path.join(sys.argv[1], "ccf-deadlines.zip")) as archive:
    entries = {"conference": [], "accept_rates": []}
    for name in sorted(archive.namelist()):
        parts = PurePosixPath(name).parts
        if len(parts) == 4 and parts[1] in entries and name.endswith(".yml") and parts[-1] != "types.yml":
            entries[parts[1]].append(archive.read(name).decode("utf-8"))


def field(block, key):
    hit = re.search(r"^[\s-]{0,6}%s:\s*(.+?)\s*$" % key, block, re.M)
    return hit.group(1).strip().strip("'\"") if hit else ""


def blocks(text):
    for block in re.split(r"\n(?=-\s*title:)", text):
        if re.match(r"\s*-\s*title:", block):
            yield block


# conference/*/*.yml -- acronym, full name, DBLP key, ranks
out = []
for text in entries["conference"]:
    for block in blocks(text):
        e = {"acronym": field(block, "title"), "name": field(block, "description"),
             "sub": field(block, "sub"), "dblp": field(block, "dblp")}
        rank = re.search(r"rank:\s*\n((?:\s+\w+:\s*\S+\s*\n)+)", block)
        if rank:
            for k, v in re.findall(r"(\w+):\s*(\S+)", rank.group(1)):
                e[k] = v.strip("'\"")
        if e["acronym"]:
            out.append(e)
if not out:
    raise ValueError("No conference acronyms found")
json.dump(out, open(os.path.join(sys.argv[1], "ccf-deadlines.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=0)
print("    %d conference entries" % len(out))

# accept_rates/*/*.yml -- keyed by the same acronym
names = {e["acronym"]: e["name"] for e in out}
rates = []
for text in entries["accept_rates"]:
    for block in blocks(text):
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
if not rates:
    raise ValueError("No conference acceptance rates found")
json.dump(rates, open(os.path.join(sys.argv[1], "ccf-accept-rates.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=0)
print("    %d conferences with acceptance rates" % len(rates))
INNER
}

if want_download ccf-deadlines.json || want_download ccf-accept-rates.json; then
  echo "==> ccf-deadlines conference acronyms and acceptance rates"
  if curl -fsSL --connect-timeout 5 --max-time 25 -o "$TMP/ccf-deadlines.zip" \
    "https://codeload.github.com/ccfddl/ccf-deadlines/zip/refs/heads/main" &&
    extract_ccf_deadlines; then
    for file in ccf-deadlines.json ccf-accept-rates.json; do
      if want_download "$file"; then publish "$file"; fi
    done
  else
    echo "Could not refresh ccf-deadlines. Continuing with available exports." >&2
  fi
fi

python3 - "$root" <<'PYTHON'
import json
import re
import sys
import tempfile
from pathlib import Path

root = Path(sys.argv[1])
directory = root / "data-sources"
sources = {
    "coreConferences": "core-conferences.csv",
    "coreJournals": "core-journals.csv",
    "ccfCatalog": "ccf-catalog.json",
    "ccfAcronyms": "ccf-deadlines.json",
    "ccfAcceptance": "ccf-accept-rates.json",
    "csconferences": "csconferences.csv",
}
sjr = max((file.name for file in directory.glob("scimagojr *.csv")
           if re.fullmatch(r"scimagojr \d{4}\.csv", file.name) and file.is_file()), default=None)
if sjr:
    sources["sjr"] = sjr
else:
    print("SCImago is available as a manual export. Pass it with --scimago.", file=sys.stderr)

catalog = root / "data-sources.yaml"
available = {key: name for key, name in sources.items()
             if (directory / name).is_file() and (directory / name).stat().st_size}
if not available:
    sys.exit("No ranking exports could be installed.")
with tempfile.TemporaryDirectory(dir=root) as staging:
    pending = Path(staging) / catalog.name
    text = "# Source files read by Venue Ranking at startup. Paths are relative to this catalog.\n"
    text += "".join(f"{key}: {json.dumps('data-sources/' + name)}\n" for key, name in available.items())
    pending.write_text(text, encoding="utf-8")
    pending.replace(catalog)

# Remove the previous tool's generated index after its replacement is available.
legacy = directory / "rankings.json"
if legacy.is_file():
    try:
        index = json.loads(legacy.read_text(encoding="utf-8"))
        if index.get("meta", {}).get("indexVersion") == 1 and index["meta"].get("profile") == "local":
            legacy.unlink()
    except (OSError, ValueError, AttributeError):
        pass
print(f"Updated {catalog}")
PYTHON
echo "Restart Zotero to load the listed rankings."
