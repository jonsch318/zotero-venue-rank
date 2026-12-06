#!/usr/bin/env python3
"""Extract the fields used by the plugin from the two upstream snapshots."""

import csv
import json
import os
import sys
from datetime import date
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from urllib.request import urlretrieve
from zipfile import ZipFile


def prepare(norwegian, openaccept, year):
    destination = Path(__file__).resolve().parents[1] / "data-sources"
    level = f"Level {year}"
    fields = ["journal_id", "Original Title", "International Title",
              "Print ISSN", "Online ISSN", "NPI Scientific Field",
              "Conference Proceedings", level]

    with open(norwegian, encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source, delimiter=";")
        if not set(fields).issubset(reader.fieldnames or []):
            raise ValueError(f"Norwegian Register export is missing expected fields for {year}")
        rows = [{field: row[field] for field in fields} for row in reader if row[level]]
        if not rows:
            raise ValueError(f"Norwegian Register export has no entries for {year}")

    with ZipFile(openaccept) as archive:
        revision = archive.comment.decode().strip()
        venues = []
        for member in sorted(archive.namelist()):
            parts = PurePosixPath(member).parts
            if len(parts) != 3 or parts[1].startswith(".") or not member.endswith(".json"):
                continue
            entry = json.loads(archive.read(member))
            venues.append({
                "acronym": entry["name"],
                "name": entry["full_name"],
                "path": "/".join(parts[1:]),
                "years": entry["yearly_data"],
            })
        if not venues or len(revision) != 40:
            raise ValueError("Expected an OpenAccept GitHub source archive with a revision")

    with (destination / "norwegian-register.csv").open("w", encoding="utf-8", newline="") as output:
        writer = csv.DictWriter(output, fields, delimiter=";", lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)

    with (destination / "openaccept.json").open("w", encoding="utf-8") as output:
        json.dump({"revision": revision, "venues": venues}, output, ensure_ascii=False, indent=2)
        output.write("\n")


if __name__ == "__main__":
    if len(sys.argv) == 4:
        prepare(*sys.argv[1:])
    elif len(sys.argv) == 1:
        with TemporaryDirectory() as temp:
            norwegian = Path(temp) / "norwegian.csv"
            openaccept = Path(temp) / "openaccept.zip"
            revision = os.environ.get("OPENACCEPT_REVISION", "e54206c8f83a9cdabbd1d2fbe90278d5b772c913")
            year = os.environ.get("NORWEGIAN_YEAR", str(date.today().year))
            urlretrieve(
                "https://kanalregister.hkdir.no/publiseringskanaler/csvliste/tidsskrift?request_locale=en",
                norwegian,
            )
            urlretrieve(f"https://codeload.github.com/OpenAccept/openaccept-metadata/zip/{revision}", openaccept)
            prepare(norwegian, openaccept, year)
        print("Public snapshots refreshed. Run build.py to rebuild the plugin.")
    else:
        sys.exit("Usage: prepare-extra-sources.py [norwegian.csv openaccept.zip year]")
