# Ranking data and licenses

The plugin’s MIT license covers its code. Ranked lists and compiled datasets can have separate copyright or database rights, even when their websites offer free downloads. The public add-on bundles data whose terms allow us to redistribute the version we compile.

## Included in the public build

| Source | What you see in Zotero | License and credit |
| --- | --- | --- |
| Norwegian Register (NPI) | The Norwegian publication level for a journal or series. Levels 1 and 2 are approved, 0 is assessed and declined, and X is under discussion. | Norwegian Directorate for Higher Education and Skills (HK-dir), under [NLOD 2.0](https://data.norge.no/nlod/en/2.0). [Official export](https://kanalregister.hkdir.no/en/informasjonsartikler/download-current-list) |
| OpenAccept | Conference acceptance percentages by year, with accepted and submitted paper counts for the main track and links to the evidence. | OpenAccept contributors, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). [Source snapshot](https://github.com/OpenAccept/openaccept-metadata/tree/e54206c8f83a9cdabbd1d2fbe90278d5b772c913) |

The add-on includes [dataset credits](addon/DATA-LICENSES.md) and project-maintained venue aliases so titles and acronyms can match the same venue.

## Add more rankings

Run the standalone setup script with Python 3.9 or later. Use `python3 setup-rankings.py` on macOS or Linux and `py -3 setup-rankings.py` on Windows. [Setup script](setup-rankings.py)

The script downloads and catalogs the available sources. Restart Zotero to load them. Run the same command to refresh the downloads. If you have a SCImago export, pass it with `--scimago "path/to/scimagojr 2025.csv"`. Use `--offline` to update the catalog from files already on disk.

| Source | What it adds | How to get it |
| --- | --- | --- |
| ICORE / CORE | Letter grades for computing conferences and journals. | Downloaded from the [CORE portal](https://portal.core.edu.au/). |
| CCF | A, B and C grades for computing journals and conferences. | Downloaded as a [structured extract](https://github.com/0xca1x/ccf-catalog-analysis) of the [CCF catalogue](https://www.ccf.org.cn/Academic_Evaluation/By_category/). |
| ccf-deadlines and csconferences | Additional conference acceptance histories. ccf-deadlines also helps match conference acronyms. | Downloaded from [ccf-deadlines](https://github.com/ccfddl/ccf-deadlines) and [csconferences](https://github.com/emeryberger/csconferences). |
| SCImago (SJR) | Journal quartiles and SJR scores. | Use **Download data** on [SCImago](https://www.scimagojr.com/journalrank.php) and pass the CSV to the script. The generated catalog uses the newest available year. |

Redistribution rights have not been established for the CORE and CCF extracts or the third-party data in ccf-deadlines. csconferences uses CC BY-NC-ND 4.0. SCImago’s terms require written permission for redistribution. Use these sources locally under their respective terms. [csconferences license](https://github.com/emeryberger/csconferences#readme) · [SCImago terms](https://www.scimagojr.com/legal-notice.php)

## Local files

The default user data folder depends on your operating system.

| Operating system | User data folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\zotero-venue-rank` |
| macOS | `~/Library/Application Support/zotero-venue-rank/` |
| Linux | `~/.local/share/zotero-venue-rank/` |

An absolute `XDG_DATA_HOME` overrides the base directory on all three platforms. The folder layout is the same on each.

```text
zotero-venue-rank/
├── data-sources.yaml
└── data-sources/
    ├── core-conferences.csv
    ├── ccf-catalog.json
    └── other source files
```

To move custom rankings between computers, copy both `data-sources.yaml` and `data-sources/` into the destination user data folder. Keep forward slashes in the catalog paths. On Windows and macOS, the setup script also imports files from the previous `~/.local/share/zotero-venue-rank/` location when setting up the native folder for the first time.

Each catalog entry identifies a source and the path to its file.

```yaml
coreConferences: "data-sources/core-conferences.csv"
ccfCatalog: "data-sources/ccf-catalog.json"
sjr: "data-sources/scimagojr 2025.csv"
```

Zotero reads only the local files listed in the catalog and builds its lookup indexes in memory at startup. The Norwegian Register and OpenAccept are available from the bundled data.

## Custom source files

Convert your data to one of the formats below, save it as UTF-8 directly under `data-sources/`, and add one entry for its source key in `data-sources.yaml`. Restart Zotero. Each key selects a parser and accepts one file. To keep the current records for that key, merge them into your custom file before pointing the catalog at it. The ranking and source labels follow the format you choose.

| Catalog key | File schema |
| --- | --- |
| `coreConferences` | Comma-separated CSV without a header. The first five fields are `id,title,acronym,source,rank` in that order. `source` is the edition label. Extra fields are ignored. |
| `coreJournals` | Comma-separated CSV with `title` and `rank` headers, plus optional `source` for the edition and one column per ISSN named `ISSN1`, `ISSN2`, and so on. |
| `ccfCatalog` | JSON array of records with `full_name`, `rank`, and `type`. Use `期刊` for journals and `会议` for conferences. Optional `abbr` provides an acronym and `url` links to the venue. |
| `sjr` | Semicolon-separated CSV with `Title` and `SJR Best Quartile` headers. Optional headers are `Type`, `Issn`, and `SJR`. Use quartiles `Q1` through `Q4`. Multiple ISSNs can go in a comma-separated cell. |
| `norwegian` | Semicolon-separated CSV with `journal_id`, `Original Title`, `International Title`, `Print ISSN`, `Online ISSN`, `NPI Scientific Field`, `Conference Proceedings`, and a year header such as `Level 2026`. Each ranked row needs a title, an ISSN, and a level of `0`, `1`, `2`, or `X`. |
| `csconferences` | Comma-separated CSV with `Conference` (acronym), `Year`, `Accepted`, and `Submitted` headers. The optional `Source` column holds an evidence URL. |
| `ccfAcceptance` | JSON array of objects with `acronym`, an optional `name`, and a `years` array. Each year record has numeric `year`, `accepted`, and `submitted` fields and an optional `source` URL. |
| `openAccept` | JSON object with `revision` (the upstream commit) and a `venues` array. Each venue has `acronym`, `name`, `path` (relative to that revision), and `years` in the same format as `ccfAcceptance`. |
| `ccfAcronyms` | JSON array of objects with `acronym` and either `name` or `dblp` (the DBLP venue key). This fills missing acronyms in `ccfCatalog`. |
| `aliases` | JSON object with an `aliases` array. Each entry has an `acronym` and a `titles` array of alternate title strings. |

For example, point the catalog at a custom journal list and a set of conference acceptance counts.

```yaml
coreJournals: "data-sources/my-journals.csv"
ccfAcceptance: "data-sources/my-acceptance.json"
```

`my-journals.csv`

```csv
title,rank,source,ISSN1
Example Journal,A,My 2026 list,1234-5679
```

`my-acceptance.json`

```json
[
  {
    "acronym": "EXCONF",
    "name": "Example Conference",
    "years": [
      { "year": 2025, "accepted": 40, "submitted": 200, "source": "https://example.org/stats" }
    ]
  }
]
```

Acceptance rates are calculated from integer counts with `1 ≤ accepted ≤ submitted`. If multiple sources have counts for the same conference and year, Zotero uses `ccfAcceptance` first, then `csconferences`, then `openAccept`.

Adding a separate source label or a new file format requires registering a source key and implementing its parser. [Catalog loader](addon/content/data-catalog.js) · [Data compiler](addon/content/data-compiler.js)
