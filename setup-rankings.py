#!/usr/bin/env python3
"""Download Venue Ranking data on Windows, macOS, and Linux."""

import argparse
import csv
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zipfile import BadZipFile, ZipFile


APP = "zotero-venue-rank"
CATALOG = "data-sources.yaml"
STANDARD = {
    "coreConferences": "core-conferences.csv",
    "coreJournals": "core-journals.csv",
    "ccfCatalog": "ccf-catalog.json",
    "ccfAcronyms": "ccf-deadlines.json",
    "ccfAcceptance": "ccf-accept-rates.json",
    "csconferences": "csconferences.csv",
}
OTHER_FORMATS = {"aliases": ".json", "norwegian": ".csv", "openAccept": ".json", "sjr": ".csv"}
SCIMAGO = re.compile(r"scimagojr [0-9]{4}\.csv")
CCF_DEADLINES = ("ccf-deadlines.json", "ccf-accept-rates.json")


def data_roots():
    xdg = Path(os.environ.get("XDG_DATA_HOME", ""))
    if xdg.is_absolute():
        return xdg / APP, None
    home = Path.home()
    legacy = home / ".local" / "share" / APP
    if sys.platform == "win32":
        local = Path(os.environ.get("LOCALAPPDATA", ""))
        return (local if local.is_absolute() else home / "AppData" / "Local") / APP, legacy
    if sys.platform == "darwin":
        return home / "Library" / "Application Support" / APP, legacy
    return legacy, None


def download(url, destination):
    request = Request(url, headers={"User-Agent": "Venue-Ranking-Setup"})
    with urlopen(request, timeout=25) as response, destination.open("wb") as file:
        shutil.copyfileobj(response, file)


def publish(source, destination):
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        pending = Path(temp) / destination.name
        shutil.copyfile(source, pending)
        pending.replace(destination)


def validate(file):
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
            raise ValueError(f"Unexpected data in {file.name}")


def extract_ccf(filename):
    with ZipFile(filename) as archive:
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
    print("    %d conferences with acceptance rates" % len(rates))
    return dict(zip(CCF_DEADLINES, (out, rates)))


def core_url(kind, edition):
    query = urlencode(dict(search="", by="all", source=edition, sort="atitle", page=1, do="Export"))
    return f"https://portal.core.edu.au/{kind}-ranks/?{query}"


def refresh(destination, missing_only):
    def wanted(name):
        current = destination / name
        return not missing_only or not current.is_file() or current.stat().st_size == 0

    urls = {
        "core-conferences.csv": core_url("conf", os.environ.get("CORE_CONF_EDITION", "ICORE2026")),
        "core-journals.csv": core_url("jnl", os.environ.get("CORE_JNL_EDITION", "CORE2020")),
        "ccf-catalog.json": (
            "https://raw.githubusercontent.com/0xca1x/ccf-catalog-analysis/HEAD/"
            "data/processed/ccf_catalog_2026_03_full.json"
        ),
        "csconferences.csv": "https://raw.githubusercontent.com/emeryberger/csconferences/main/csconferences.csv",
    }
    with tempfile.TemporaryDirectory() as temp_dir:
        temp = Path(temp_dir)
        for name, url in urls.items():
            if not wanted(name):
                continue
            print(f"==> {name}", flush=True)
            try:
                download(url, temp / name)
                validate(temp / name)
            except (OSError, ValueError, AttributeError) as error:
                print(f"Could not refresh {name}. {error}", file=sys.stderr)
                continue
            publish(temp / name, destination / name)

        if any(wanted(name) for name in CCF_DEADLINES):
            print("==> ccf-deadlines conference acronyms and acceptance rates", flush=True)
            archive = temp / "ccf-deadlines.zip"
            try:
                download("https://codeload.github.com/ccfddl/ccf-deadlines/zip/refs/heads/main", archive)
                extracted = extract_ccf(archive)
            except (OSError, ValueError, BadZipFile) as error:
                print(f"Could not refresh ccf-deadlines. {error}", file=sys.stderr)
            else:
                for name, content in extracted.items():
                    if wanted(name):
                        (temp / name).write_text(json.dumps(content, ensure_ascii=False, indent=0), encoding="utf-8")
                        publish(temp / name, destination / name)


def catalog_files(catalog):
    if not catalog.is_file():
        return {}
    extensions = {key: Path(name).suffix for key, name in STANDARD.items()} | OTHER_FORMATS
    files = {}
    for line in catalog.read_text(encoding="utf-8-sig").splitlines():
        match = re.fullmatch(r"(\w+):\s+(.+)", line.strip())
        if not match or match[1] not in extensions:
            continue
        key, value = match.groups()
        try:
            path = json.loads(value) if value.startswith('"') else value
        except ValueError:
            continue
        if isinstance(path, str) and re.fullmatch(r"data-sources/[\w .-]+", path, re.ASCII):
            name = path.split("/")[1]
            if name.endswith(extensions[key]):
                files[key] = name
    return files


def copy_sources(origin, destination, names):
    for name in set(names):
        source = origin / name
        target = destination / name
        if source.is_file() and not target.exists():
            publish(source, target)


def setup(args):
    root, legacy = data_roots()
    destination = root / "data-sources"
    destination.mkdir(parents=True, exist_ok=True)
    catalog = root / CATALOG
    existing = catalog_files(catalog)
    if legacy and not catalog.exists():
        existing = catalog_files(legacy / CATALOG)
        legacy_sources = legacy / "data-sources"
        copy_sources(legacy_sources, destination, [
            *STANDARD.values(), *existing.values(),
            *(file.name for file in legacy_sources.glob("scimagojr *.csv") if SCIMAGO.fullmatch(file.name)),
        ])

    checkout_sources = Path(__file__).resolve().parent / "data-sources"
    copy_sources(checkout_sources, destination, [
        *STANDARD.values(),
        *(file.name for file in checkout_sources.glob("scimagojr *.csv") if SCIMAGO.fullmatch(file.name)),
    ])
    if args.scimago:
        source = args.scimago
        if not source.is_file() or not SCIMAGO.fullmatch(source.name):
            raise ValueError("Pass an existing SCImago export named scimagojr YYYY.csv.")
        validate(source)
        publish(source, destination / source.name)

    if not args.offline:
        refresh(destination, args.missing_only)

    sources = STANDARD | existing
    sjr = max((file.name for file in destination.glob("scimagojr *.csv")
               if SCIMAGO.fullmatch(file.name) and file.is_file() and file.stat().st_size), default=None)
    if args.scimago or (sjr and ("sjr" not in existing or SCIMAGO.fullmatch(existing["sjr"]))):
        sources["sjr"] = args.scimago.name if args.scimago else sjr
    if "sjr" not in sources:
        print("SCImago is available as a manual export. Pass it with --scimago.", file=sys.stderr)

    available = {key: name for key, name in sources.items()
                 if (destination / name).is_file() and (destination / name).stat().st_size}
    if not available:
        raise ValueError("No ranking exports could be installed.")
    with tempfile.TemporaryDirectory(dir=root) as temp:
        pending = Path(temp) / CATALOG
        text = "# Source files read by Venue Ranking at startup. Paths are relative to this catalog.\n"
        text += "".join(f"{key}: {json.dumps('data-sources/' + name)}\n" for key, name in available.items())
        pending.write_text(text, encoding="utf-8")
        pending.replace(catalog)

    old_index = destination / "rankings.json"
    if old_index.is_file():
        try:
            metadata = json.loads(old_index.read_text(encoding="utf-8")).get("meta", {})
            if metadata.get("indexVersion") == 1 and metadata.get("profile") == "local":
                old_index.unlink()
        except (OSError, ValueError, AttributeError):
            pass
    print(f"Updated {catalog}")
    print("Restart Zotero to load the listed rankings.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--offline", action="store_true", help="Update the catalog from existing files.")
    mode.add_argument("--missing-only", action="store_true", help="Download only missing exports.")
    parser.add_argument("--scimago", type=Path, help="Import a CSV named scimagojr YYYY.csv.")
    try:
        setup(parser.parse_args())
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
