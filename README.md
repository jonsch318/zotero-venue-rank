# Venue Ranking for Zotero

See Norwegian Register journal levels and OpenAccept conference acceptance rates in Zotero's item list and item pane. Acceptance rates show the conference edition year and link to their source.

## Setup

Download the `.xpi` from the latest GitHub release. In Zotero 7–10, open **Tools → Add-ons**, then use the gear menu to install the file. Right-click a column header to enable **Venue Rank**, **Accept. Rate**, or an individual source column.

Optional citation counts and author h-indices come from OpenAlex. Lookups are off by default. When enabled, a lookup sends the item's DOI or title and year to OpenAlex and caches the result locally.

### Local rankings

The setup script adds CORE, CCF, and more conference acceptance rates. It needs Python 3.9 or later. On macOS or Linux, run:

```sh
curl -fsSL https://github.com/jonsch318/zotero-venue-rank/releases/latest/download/setup-rankings.sh | bash
```

On Windows, run these commands in PowerShell.

```powershell
Invoke-WebRequest -UseBasicParsing 'https://github.com/jonsch318/zotero-venue-rank/releases/latest/download/setup-rankings.py' -OutFile setup-rankings.py
py -3 .\setup-rankings.py
```

For SCImago, select a year and click **Download data**. Save the export as `scimagojr YYYY.csv` using the selected year. Pass `--scimago "path/to/scimagojr 2025.csv"` to the Python script, or append `-s -- --scimago "path/to/scimagojr 2025.csv"` after `bash` in the macOS and Linux command. [SCImago Journal Rankings](https://www.scimagojr.com/journalrank.php)

The script saves the source files and `data-sources.yaml` in the [user data folder for your OS](DATA-SOURCES.md#local-files). Run the same setup command to refresh the files, then restart Zotero.

## Build and release

With Node.js and Python installed, run `python3 build.py` on macOS or Linux, or `py -3 build.py` on Windows. The build runs the tests and writes the same cross-platform `.xpi` to `build/`.

To release, update the version in `addon/manifest.json` and push a matching tag such as `v1.3.0` on a commit in `main` or `master`. GitHub Actions checks the data allowlist, runs the tests, and publishes the `.xpi` and Zotero update feed.

## Credits and License

See [data sources](DATA-SOURCES.md) for coverage and [dataset credits](addon/DATA-LICENSES.md) for reuse terms. The plugin code is [MIT licensed](LICENSE).
