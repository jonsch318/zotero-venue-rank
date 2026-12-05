#!/usr/bin/env node
/*
 * Downloads OpenAlex conference sources into data-sources/openalex-conferences.json.
 *
 *   node tools/fetch-openalex.js
 *
 * Only conferences are taken: OpenAlex's journal metrics would largely restate
 * what SCImago already provides, whereas conferences are the one venue class
 * SCImago assigns no quartile to at all.
 *
 * OpenAlex is CC0 and asks for a contact address to get the "polite pool".
 */
"use strict";

const fs = require("fs");
const path = require("path");

const MAILTO = process.env.OPENALEX_MAILTO || "zotero-venue-ranking@example.com";
const FILTER = "type:conference,works_count:>0";
const SELECT = [
	"id", "display_name", "alternate_titles", "abbreviated_title", "issn_l", "issn",
	"type", "works_count", "cited_by_count", "summary_stats", "homepage_url"
].join(",");
const PER_PAGE = 200;
const OUT = path.join(__dirname, "..", "data-sources", "openalex-conferences.json");

async function main() {
	let cursor = "*";
	let all = [];
	let total = null;

	while (cursor) {
		let url = "https://api.openalex.org/sources"
			+ `?filter=${encodeURIComponent(FILTER)}`
			+ `&select=${encodeURIComponent(SELECT)}`
			+ `&per-page=${PER_PAGE}&cursor=${encodeURIComponent(cursor)}`
			+ `&mailto=${encodeURIComponent(MAILTO)}`;

		let res = await fetch(url, { headers: { "User-Agent": `zotero-venue-ranking (mailto:${MAILTO})` } });
		if (!res.ok) throw new Error(`OpenAlex returned ${res.status} ${res.statusText}`);
		let body = await res.json();

		if (total === null) {
			total = body.meta.count;
			console.log("  %d conference sources to fetch", total);
		}
		all.push(...body.results);
		cursor = body.meta.next_cursor;
		process.stdout.write(`\r  ${all.length}/${total}`);
		if (!body.results.length) break;
	}
	process.stdout.write("\n");

	fs.writeFileSync(OUT, JSON.stringify(all));
	console.log("  wrote %s (%d KB)", path.relative(path.join(__dirname, ".."), OUT),
		Math.round(fs.statSync(OUT).size / 1024));
}

main().catch((e) => {
	console.error("failed: " + e.message);
	process.exit(1);
});
