# Venue Ranking for Zotero

See Norwegian Register journal levels and OpenAccept conference acceptance rates in Zotero's item list and item pane. Acceptance rates show the conference edition year and link to their source.

## Setup

Download the `.xpi` from the latest GitHub release. In Zotero 7–10, open **Tools → Add-ons**, then use the gear menu to install the file. Right-click a column header to enable **Venue Rank**, **Accept. Rate**, or an individual source column.

Optional citation counts and author h-indices come from OpenAlex. Lookups are off by default. When enabled, a lookup sends the item's DOI or title and year to OpenAlex and caches the result locally.

### Local rankings

Run this with Bash, `curl`, and Python 3 to add CORE, CCF, and more conference acceptance rates.

```sh
curl -fsSL https://github.com/jonsch318/zotero-venue-rank/releases/latest/download/setup-rankings.sh | bash
```

For SCImago, select a year on the Journal Rankings page and click **Download data**. Save the CSV as `scimagojr YYYY.csv`, using the year you selected. To import it, append `-s -- --scimago "/path/to/scimagojr 2025.csv"` after `bash`. [SCImago Journal Rankings](https://www.scimagojr.com/journalrank.php) · [Setup script](setup-rankings.sh)

The script saves the CSV and JSON files under `~/.local/share/zotero-venue-rank/data-sources/` and lists them in `data-sources.yaml`. Zotero builds its lookup index in memory at startup. Run the script again to refresh the files, then restart Zotero. [Data setup and licenses](DATA-SOURCES.md#add-more-rankings)

## Build and release

Run `./build.sh` with Node.js and `zip` installed. It builds the index from the bundled data, runs the tests, and writes the `.xpi` to `build/`.

To release, update the version in `addon/manifest.json` and push a matching tag such as `v1.3.0` on a commit in `main` or `master`. GitHub Actions checks the data allowlist, runs the tests, and publishes the `.xpi` and Zotero update feed.

## Credits and License

See [data sources](DATA-SOURCES.md) for coverage and [dataset credits](addon/DATA-LICENSES.md) for reuse terms. The plugin code is [MIT licensed](LICENSE).
