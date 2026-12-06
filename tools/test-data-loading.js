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
async function check({ catalog, rank, expectedRank, xdg = "/data", os = "Linux",
	home = "/home/user", localAppData = "", base = "/data", legacyFallback = false }) {
	const paths = os === "WINNT" ? path.win32 : path.posix;
	const root = paths.join(base, "zotero-venue-rank");
	const catalogPath = paths.join(root, "data-sources.yaml");
	const sjrFile = paths.join(root, "data-sources", "scimagojr 2025.csv");
	const coreFile = paths.join(root, "data-sources", "custom.csv");
	const reads = [];
	let matcher;
	const sandbox = vm.createContext({
		PathUtils: { join: paths.join },
		IOUtils: {
			async exists(file) {
				reads.push(file);
				return file === catalogPath && catalog !== undefined;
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
			appinfo: { OS: os },
			env: { get: name => ({ XDG_DATA_HOME: xdg, LOCALAPPDATA: localAppData })[name] },
			dirsvc: { get: () => ({ path: home }) },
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
	assert(reads.includes(catalogPath));
	if (legacyFallback) assert(reads.includes(paths.join(home, "Library", "Application Support", "zotero-venue-rank", "data-sources.yaml")));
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
	await check({ xdg: "", base: "/home/user/.local/share" });
	await check({ catalog: "sjr: ../other.csv" });
	await check({ catalog, rank: "Q1", expectedRank: "Q1" });
	await check({ catalog, rank: "Q2", expectedRank: "Q2" });
	const local = { catalog, rank: "Q1", expectedRank: "Q1", xdg: "" };
	await check({ ...local, os: "Darwin", base: "/home/user/Library/Application Support" });
	await check({ ...local, os: "Darwin", base: "/home/user/.local/share", legacyFallback: true });
	await check({ ...local, os: "WINNT", home: "C:\\Users\\Test User",
		localAppData: "D:\\App Data", base: "D:\\App Data" });
	await check({ ...local, os: "WINNT", home: "C:\\Users\\Test User",
		base: "C:\\Users\\Test User\\AppData\\Local" });
	await check({ ...local, os: "WINNT", home: "C:\\Users\\Test User",
		xdg: "D:\\Custom Venue Data", base: "D:\\Custom Venue Data" });
	console.log("Ranking source catalog and startup fallback checks passed");
}

main().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
