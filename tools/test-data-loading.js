#!/usr/bin/env node
/* Exercise the Zotero startup path with and without a local ranking index. */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { version } = require("../addon/manifest.json");

const addon = path.join(__dirname, "..", "addon");
const bundledFile = process.env.VENUE_RANKING_DATA_FILE || path.join(addon, "data", "rankings.js");
const root = "/data/zotero-venue-rank";
const catalogFile = root + "/data-sources.yaml";
const sjrFile = root + "/data-sources/scimagojr 2025.csv";
const coreFile = root + "/data-sources/custom.csv";

async function check({ catalog, rank, expectedRank, xdg = "/data" }) {
	const catalogPath = xdg === "/data" ? catalogFile : "/home/user/.local/share/zotero-venue-rank/data-sources.yaml";
	const reads = [];
	let matcher;
	const sandbox = vm.createContext({
		PathUtils: { join: path.posix.join },
		IOUtils: {
			async exists(file) {
				assert.equal(file, catalogPath);
				return catalog !== undefined;
			},
			async readUTF8(file) {
				reads.push(file);
				if (file === catalogPath) return catalog;
				if (file === coreFile) return "1,International Conference on Software Engineering,ICSE,ICORE2026,A*,No";
				assert.equal(file, sjrFile);
				return rank && `Title;Type;Issn;SJR Best Quartile;SJR\nNature;journal;00280836;${rank};24\n`;
			}
		},
		Zotero: { debug() {} },
		Components: { interfaces: { nsIFile: {} } },
		Services: {
			env: { get: () => xdg },
			dirsvc: { get: () => ({ path: "/home/user" }) },
			scriptloader: {
				loadSubScript(uri) {
					const file = uri.replace(/^test:\//, "");
					reads.push(file);
					if (file === "content/plugin.js") {
						sandbox.VenueRanking = {
							init: () => { matcher = sandbox.VenueMatcher.create(sandbox.VenueRankingData); },
							addToAllWindows() {},
							async main() {}
						};
					}
					else {
						const filename = file === "data/rankings.js" ? bundledFile : path.join(addon, file);
						vm.runInContext(fs.readFileSync(filename, "utf8"), sandbox, { filename });
					}
				}
			}
		}
	});
	vm.runInContext(fs.readFileSync(path.join(addon, "bootstrap.js"), "utf8"), sandbox);
	await sandbox.startup({ rootURI: "test:/", version });
	assert.equal(matcher.data.meta.profile, expectedRank ? "local" : "public");
	if (expectedRank) {
		const match = matcher.match({ kind: "journal", venues: ["Nature"], sources: ["sjr"] });
		assert.equal(match.results.sjr.rank, expectedRank);
		const core = matcher.match({ kind: "conf", venues: ["ICSE"], sources: ["core"] });
		assert.equal(core.results.core.rank, "A*");
	}
	else {
		assert(!reads.includes(sjrFile));
		assert(!reads.includes(coreFile));
	}
}

async function main() {
	const catalog = '# Local rankings\nsjr: "data-sources/scimagojr 2025.csv"\ncoreConferences: data-sources/custom.csv\n';
	await check({ xdg: "" });
	await check({ catalog: "sjr: ../other.csv" });
	await check({ catalog, rank: "Q1", expectedRank: "Q1" });
	await check({ catalog, rank: "Q2", expectedRank: "Q2" });
	console.log("Ranking source catalog and startup fallback checks passed");
}

main().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
