# Venue Ranking for Zotero

See Norwegian Register journal levels and OpenAccept conference acceptance rates in Zotero's item list and item pane. Acceptance rates show the conference edition year and link to their source.

## Install

Download the `.xpi` from the latest GitHub release. In Zotero 7–10, open **Tools → Add-ons**, then use the gear menu to install the file. Right-click a column header to enable **Venue Rank**, **Accept. Rate**, or an individual source column.

Optional citation counts and author h-indices come from OpenAlex. Lookups are off by default. When enabled, a lookup sends the item's DOI or title and year to OpenAlex and caches the result locally.

## Build and release

Run `./build.sh` with Node.js and `zip` installed. It builds the index from the bundled data, runs the tests, and writes the `.xpi` to `build/`.

Choose which sources to compile in [build-config.js](build-config.js). Set `public` or `local` to `false` to leave a source out. For your own CORE, CCF, or SCImago exports, see the [local build instructions](DATA-SOURCES.md#local-data).

To release, update the version in `addon/manifest.json` and push a matching tag such as `v1.2.0` on a commit in `main` or `master`. GitHub Actions checks the data allowlist, runs the tests, and publishes the `.xpi` and Zotero update feed.

## Credits and License

See [data sources](DATA-SOURCES.md) for coverage and [dataset credits](addon/DATA-LICENSES.md) for reuse terms. The plugin code is [MIT licensed](LICENSE).
