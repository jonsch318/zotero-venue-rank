#!/usr/bin/env node
/* Matching regression harness: node tools/test-matching.js [--all] */
"use strict";
const VenueMatcher = require("../addon/content/matcher.js");
const bundled = require(process.env.VENUE_RANKING_DATA_FILE || "../addon/data/rankings.js");

async function main() {
	const data = process.argv.includes("--local-data") ? await require("./local-data.js").loadLocalData(bundled) : bundled;
	const m = VenueMatcher.create(data);

	// [itemKind, venue, ISSN, expected CORE rank, expected SJR quartile, needs curated aliases]
	// "" means "expect no match"; a missing SJR entry means "do not check".
	const CASES = [
		// --- conferences: proceedings titles as publishers/importers write them ---
		["conf", "Proceedings of the 44th International Conference on Software Engineering", "", "A*"],
		["conf", "ICSE '22: Proceedings of the 44th International Conference on Software Engineering", "", "A*"],
		["conf", "International Conference on Software Engineering (ICSE)", "", "A*"],
		["conf", "2019 IEEE/ACM 41st International Conference on Software Engineering (ICSE)", "", "A*"],
		["conf", "Proceedings of the 2021 CHI Conference on Human Factors in Computing Systems", "", "A*"],
		["conf", "CHI Conference on Human Factors in Computing Systems", "", "A*"],
		["conf", "Advances in Neural Information Processing Systems 35 (NeurIPS 2022)", "", "A*"],
		["conf", "Proceedings of the 39th International Conference on Machine Learning", "", "A*"],
		["conf", "International Conference on Learning Representations", "", "A*"],
		["conf", "AAAI Conference on Artificial Intelligence", "", "A*"],
		["conf", "Proceedings of the IEEE/CVF Conference on Computer Vision and Pattern Recognition", "", "A*"],
		["conf", "Proceedings of the 30th USENIX Security Symposium", "", "A*"],
		["conf", "ACM SIGPLAN Conference on Programming Language Design and Implementation", "", "A*"],
		["conf", "Proceedings of the 26th ACM SIGKDD International Conference on Knowledge Discovery & Data Mining", "", "A*"],
		["conf", "Proceedings of the ACM Web Conference 2023", "", "A*", undefined, true],
		["conf", "European Conference on Computer Vision", "", "A*"],
		["conf", "Proceedings of the 29th ACM Joint Meeting on European Software Engineering Conference and Symposium on the Foundations of Software Engineering", "", "A*", undefined, true],
		["conf", "MICRO-54: 54th Annual IEEE/ACM International Symposium on Microarchitecture", "", "A*"],
		["conf", "Proceedings of the 21st International Conference on Autonomous Agents and Multiagent Systems", "", "A"],
		["conf", "Interspeech 2020", "", "A"],
		["conf", "Australasian Computing Education Conference", "", "Australasian B"],
		["conf", "Asia-Pacific Software Engineering Conference", "", "C"],
		["conf", "Proceedings of the VLDB Endowment", "", "A*", undefined, true],
		["conf", "ACM Symposium on User Interface Software and Technology", "", "A*"],
		// --- journals ---
		["journal", "ACM Computing Surveys", "", "A*", "Q1"],
		["journal", "ACM Comput. Surv.", "0360-0300", "A*", "Q1"],
		["journal", "ACM Comput. Surv.", "", "A*"],
		["journal", "IEEE Trans. Softw. Eng.", "", "A*"],
		["journal", "Journal of Machine Learning Research", "", "A*"],
		["journal", "IEEE Transactions on Software Engineering", "", "A*"],
		["journal", "ACM Transactions on Computer-Human Interaction", "", "A*"],
		["journal", "IEEE Transactions on Pattern Analysis and Machine Intelligence", "", "A*"],
		["journal", "ACM Transactions on Database Systems", "0362-5915", "A*", "Q2"],
		// --- SJR covers what the CS lists do not ---
		["journal", "Nature", "", "", "Q1"],
		["journal", "The Lancet", "", "", "Q1"],
		["journal", "American Economic Review", "", "", "Q1"],
		["journal", "Journal of Political Economy", "", "", "Q1"],
		["journal", "PLoS ONE", "", "", "Q1"],
		["journal", "New England Journal of Medicine", "", "", "Q1"],
		["journal", "Zeitschrift fur Soziologie", "", "", "Q3"],
		// --- things that must NOT match ---
		["conf", "Some Entirely Made Up Symposium on Nothing At All", "", ""],
		["journal", "Nature Machine Intelligence", "", "", "Q1"],
		["journal", "Communications of the ACM", "", ""],
		["journal", "Proceedings of the ACM on Human-Computer Interaction", "", ""],
		["journal", "Totally Made Up Journal of Nothing", "", "", ""],
	];

	const N = require("../addon/content/normalize.js");
	let pass = 0, fail = 0;
	const showAll = process.argv.includes("--all");

	const aliases = require("../build-config.js").aliases;
	const hasAliases = data.meta.inputs.includes(aliases?.file);

	for (const [kind, venue, issn, expected, expectedSJR, needsAliases] of CASES) {
		const checkCore = !!data.sources.core?.[kind].e.length && (!needsAliases || hasAliases);
		const checkSJR = !!data.sources.sjr && expectedSJR !== undefined;
		if (!checkCore && !checkSJR) continue;
		const out = m.match({
			kind, venues: [venue], issns: N.extractISSNs(issn), strictness: "loose"
		});
		const core = out.results.core;
		const ccf = out.results.ccf;
		const sjr = out.results.sjr;
		const got = core ? core.rank : "";
		const gotSJR = sjr ? sjr.rank : "";
		let ok = (!checkCore || got === expected) && (!checkSJR || gotSJR === expectedSJR);
		ok ? pass++ : fail++;
		if (!ok || showAll) {
			console.log(`${ok ? "ok  " : "FAIL"} [${kind}] ${venue.slice(0, 72)}`);
			console.log(`       CORE expected=${expected || "(none)"} got=${got || "(none)"}`
				+ (core ? `  via ${core.tier} -> "${core.title}"${core.ambiguous ? " [ambiguous]" : ""}` : ""));
			if (expectedSJR !== undefined) {
				console.log(`       SJR  expected=${expectedSJR || "(none)"} got=${gotSJR || "(none)"}`
					+ (sjr ? `  via ${sjr.tier} -> "${sjr.title}"` : ""));
			}
			if (ccf) console.log(`       CCF=${ccf.rank} via ${ccf.tier} -> "${ccf.title}"`);
		}
	}
	for (const [source, query, expected] of [
		["norwegian", { kind: "journal", venues: [], issns: N.extractISSNs("0028-0836") }, "Level 2"],
		["accept", { kind: "conf", venues: ["Proceedings of EACL 2024"] }, "20.3%"],
		["accept", { kind: "conf", venues: ["Some Entirely Made Up Symposium on Nothing At All"] }, ""]
	]) {
		if (!data.sources[source]) continue;
		if (expected === "20.3%" && !data.sources.accept.confEdition.includes("OpenAccept")) continue;
		const result = m.match({ ...query, sources: [source] }).results[source];
		if (expected === "20.3%" && result?.history?.[0] && result.history[0].dataset !== "OpenAccept") continue;
		const got = result?.rank || "";
		if (got === expected) pass++;
		else {
			fail++;
			console.log(`FAIL [${source}] ${query.venues[0] || query.issns[0]} expected=${expected} got=${got}`);
		}
	}
	console.log(`\n${pass} passed, ${fail} failed`);
	if (fail) process.exitCode = 1;
}

main().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
