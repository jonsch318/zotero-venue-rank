#!/usr/bin/env python3
"""Build a Venue Ranking XPI on Windows, macOS, or Linux."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urljoin
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parent


def run(*command, **kwargs):
    subprocess.run(command, cwd=ROOT, check=True, **kwargs)


def check_release_data():
    tracked = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "data-sources", "addon/data", "build"], cwd=ROOT
    )
    run("node", "tools/release-data.js", input=tracked)


def write_json(filename, data):
    filename.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def build(local_data):
    manifest = json.loads((ROOT / "addon" / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    release_url = os.environ.get("RELEASE_REPOSITORY_URL")
    release_tag = os.environ.get("RELEASE_TAG")
    if release_url or release_tag:
        if local_data:
            raise ValueError("GitHub releases require the public data build.")
        if (not release_url or not release_url.startswith("https://")
                or not re.fullmatch(r"v\d+\.\d+\.\d+", release_tag or "")
                or release_tag != f"v{version}"):
            raise ValueError(f"Expected an HTTPS release repository and tag v{version}.")
        check_release_data()

    print("==> checking manifest", flush=True)
    run("node", "tools/check-manifest.js")
    if local_data:
        print("==> setting up local data", flush=True)
        run(sys.executable, "setup-rankings.py", "--missing-only")

    build_dir = ROOT / "build"
    output = build_dir / "local" if local_data else build_dir
    output.mkdir(parents=True, exist_ok=True)
    name = "venue-ranking-local" if local_data else "venue-ranking"
    filename = f"{name}-{version}.xpi"

    with tempfile.TemporaryDirectory(prefix="package.", dir=build_dir) as work_dir:
        work = Path(work_dir)
        stage = work / "addon"
        ranking_file = stage / "data" / "rankings.js"
        environment = dict(os.environ, VENUE_RANKING_DATA_FILE=str(ranking_file))
        print("==> compiling bundled ranking data", flush=True)
        run("node", "tools/build-data.js", env=environment)
        print("==> running tests", flush=True)
        run("node", "tools/test-matching.js", env=environment)
        run("node", "tools/test-plugin.js", env=environment)
        run("node", "tools/test-data-loading.js", env=environment)

        print("==> packaging", flush=True)
        run("node", "tools/release-data.js", ranking_file)
        for directory in ("content", "locale"):
            shutil.copytree(ROOT / "addon" / directory, stage / directory)
        for file in ("bootstrap.js", "prefs.js", "DATA-LICENSES.md"):
            shutil.copyfile(ROOT / "addon" / file, stage / file)
        shutil.copyfile(ROOT / "LICENSE", stage / "LICENSE")

        zotero = manifest["applications"]["zotero"]
        asset_base = urljoin(zotero["update_url"], ".")
        if local_data:
            manifest["name"] += " (Local Data)"
        if release_url:
            repository = release_url.rstrip("/") + "/"
            manifest["homepage_url"] = repository
            zotero["update_url"] = urljoin(repository, "releases/latest/download/update.json")
            asset_base = urljoin(repository, f"releases/download/{release_tag}/")
        write_json(stage / "manifest.json", manifest)

        package = work / filename
        with ZipFile(package, "w", compression=ZIP_DEFLATED) as archive:
            for file in sorted(stage.rglob("*")):
                relative = file.relative_to(stage)
                if file.is_file() and all(not part.startswith(".") for part in relative.parts):
                    archive.write(file, relative.as_posix())
        package.replace(output / filename)

        if not local_data:
            update = {
                "version": version,
                "update_link": urljoin(asset_base, filename),
                "applications": {"zotero": {
                    key: zotero[key] for key in ("strict_min_version", "strict_max_version")
                }},
            }
            write_json(work / "update.json", {"addons": {zotero["id"]: {"updates": [update]}}})
            (work / "update.json").replace(output / "update.json")

    print(f"Built {(output / filename).relative_to(ROOT)}")
    print("Install in Zotero using Tools > Add-ons > Install Add-on From File.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--local-data", action="store_true", help="Set up local data and build the local XPI.")
    mode.add_argument("--check-release-data", action="store_true", help="Check tracked data against the release allowlist.")
    args = parser.parse_args()
    try:
        if args.check_release_data:
            check_release_data()
        else:
            build(args.local_data)
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
