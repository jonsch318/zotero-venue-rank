#!/usr/bin/env python3
"""Exercise the standalone installer and catalog on the host platform."""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix="Venue Ranking Test ") as directory:
    work = Path(directory)
    home = work / "Test Home"
    legacy = home / ".local" / "share" / "zotero-venue-rank"
    sources = legacy / "data-sources"
    sources.mkdir(parents=True)
    (sources / "my-conferences.csv").write_text("1,Example Conference,EXCONF,Test,A\n", encoding="utf-8")
    (sources / "my-acceptance.json").write_text(
        '[{"acronym":"EXCONF","years":[{"year":2025,"accepted":20,"submitted":100}]}]', encoding="utf-8-sig"
    )
    (legacy / "data-sources.yaml").write_text(
        'coreConferences: "data-sources/my-conferences.csv"\nccfAcceptance: "data-sources/my-acceptance.json"\n',
        encoding="utf-8-sig"
    )
    export = work / "scimagojr 2025.csv"
    export.write_text("Title;SJR Best Quartile\nExample Journal;Q1\n", encoding="utf-8")

    installer = work / "setup-rankings.py"
    shutil.copyfile(ROOT / installer.name, installer)
    env = dict(os.environ, HOME=str(home), USERPROFILE=str(home), LOCALAPPDATA=str(home / "Local App Data"))
    env.pop("XDG_DATA_HOME", None)
    if sys.platform == "win32":
        destination = Path(env["LOCALAPPDATA"]) / "zotero-venue-rank"
    elif sys.platform == "darwin":
        destination = home / "Library" / "Application Support" / "zotero-venue-rank"
    else:
        destination = legacy
    subprocess.run([sys.executable, installer, "--offline", "--scimago", export], cwd=work, env=env, check=True)

    catalog = (destination / "data-sources.yaml").read_text(encoding="utf-8")
    assert 'coreConferences: "data-sources/my-conferences.csv"' in catalog
    assert 'sjr: "data-sources/scimagojr 2025.csv"' in catalog
    assert (destination / "data-sources" / "my-conferences.csv").is_file()
    assert (destination / "data-sources" / export.name).is_file()
    assert (sources / "my-conferences.csv").is_file()
    assert not (destination / "data-sources" / "rankings.json").exists()
    subprocess.run(["node", "-e", """
const assert = require("node:assert/strict");
const { loadLocalData } = require("./tools/local-data.js");
loadLocalData({ meta: { inputs: [] }, sources: {} }).then(({ sources }) => {
    assert.equal(sources.core.conf.e[0][2], "A");
    assert.equal(sources.sjr.journal.e[0][2], "Q1");
    assert.equal(sources.accept.histories[0][0].rate, "20.0%");
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
"""], cwd=ROOT, env=env, check=True)
    print("Standalone installer and native catalog path checks passed.")
