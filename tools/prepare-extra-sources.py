#!/usr/bin/env python3
"""Extract the fields used by the plugin from the two upstream snapshots."""

import csv
import json
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


norwegian, openaccept, year = sys.argv[1:]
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
