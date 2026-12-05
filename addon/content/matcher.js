/*
 * Venue -> ranking lookup. Pure JS: knows nothing about Zotero, so it can be
 * exercised from Node (see tools/test-matching.js).
 */
"use strict";

var VenueMatcher = (function () {
	const N = (typeof VenueNormalize !== "undefined")
		? VenueNormalize
		: require("./normalize.js");

	// Match tiers, best first. `confidence` drives the strictness preference.
	const TIERS = {
		issn:     { order: 1, confidence: "exact",  label: "ISSN" },
		title:    { order: 2, confidence: "exact",  label: "exact title" },
		acronym:  { order: 3, confidence: "strong", label: "acronym" },
		phrase:   { order: 4, confidence: "strong", label: "title contained" },
		skeleton: { order: 5, confidence: "weak",   label: "approximate title" },
		fuzzy:    { order: 6, confidence: "weak",   label: "fuzzy title" }
	};

	const CONFIDENCE_RANK = { exact: 0, strong: 1, weak: 2 };
	const STRICTNESS_MAX = { strict: 0, normal: 1, loose: 2 };

	const MIN_PHRASE_TOKENS = 3;
	// Fraction of the query's tokens a contained title must cover.
	const MIN_PHRASE_COVERAGE = 0.7;
	const FUZZY_THRESHOLD = 0.86;

	function toArray(v) {
		if (v === undefined) return [];
		return Array.isArray(v) ? v : [v];
	}

	/**
	 * Containment matching, done from the query side: a title is "contained" in
	 * the query exactly when it equals one of the query's contiguous token
	 * n-grams. Enumerating those (a handful, since the query is short) and
	 * hashing them beats scanning tens of thousands of index keys.
	 *
	 * Longest n-grams first, so the most specific title wins.
	 */
	function ngramLookup(map, queryKey, minCoverage) {
		let toks = queryKey.split(" ");
		let minLen = Math.max(MIN_PHRASE_TOKENS, Math.ceil(toks.length * minCoverage));
		for (let len = toks.length; len >= minLen; len--) {
			for (let start = 0; start + len <= toks.length; start++) {
				let cand = toks.slice(start, start + len).join(" ");
				if (map[cand] !== undefined) return { key: cand, idxs: map[cand] };
			}
		}
		return null;
	}

	function keyList(index) {
		if (!index._keys) index._keys = Object.keys(index.k1);
		return index._keys;
	}

	/**
	 * Lazily built token -> key-index postings, used to narrow the fuzzy tier.
	 * Only the query's rarest token is looked up: to clear the similarity
	 * threshold a title has to share nearly every token with the query anyway,
	 * so a candidate that lacks the rarest one could not have scored.
	 */
	function tokenPostings(index) {
		if (!index._postings) {
			let map = new Map();
			let keys = keyList(index);
			for (let i = 0; i < keys.length; i++) {
				for (let tok of new Set(keys[i].split(" "))) {
					let bucket = map.get(tok);
					if (!bucket) map.set(tok, bucket = []);
					bucket.push(i);
				}
			}
			index._postings = map;
		}
		return index._postings;
	}

	/**
	 * Several entries can share a key (e.g. a renamed conference listed twice).
	 * If they agree on the rank there is nothing to disambiguate; otherwise
	 * prefer the entry whose title is closest to what the item actually says.
	 */
	function resolve(index, idxs, queryK1) {
		idxs = toArray(idxs);
		if (idxs.length === 1) return { idx: idxs[0], ambiguous: false, alternatives: [] };

		let ranks = new Set(idxs.map(i => index.e[i][2]));
		if (ranks.size === 1) return { idx: idxs[0], ambiguous: false, alternatives: [] };

		let best = idxs[0], bestScore = -1;
		for (let i of idxs) {
			let score = N.similarity(N.key1(index.e[i][0]), queryK1);
			if (score > bestScore) { bestScore = score; best = i; }
		}
		return { idx: best, ambiguous: true, alternatives: idxs.filter(i => i !== best) };
	}

	/**
	 * Try every tier against one venue string; returns the best hit or null.
	 * `maxConf` is the loosest confidence the caller will accept -- tiers above
	 * it are skipped rather than computed and discarded, which matters because
	 * the SCImago index has ~31k titles in it.
	 */
	function lookupOne(index, query, maxConf) {
		if (!index || !index.e.length) return null;
		let keys = N.keys(query);
		if (!keys.k1) return null;
		if (maxConf === undefined) maxConf = CONFIDENCE_RANK.weak;
		let allows = conf => CONFIDENCE_RANK[conf] <= maxConf;

		let hit = (tier, idxs) => {
			let r = resolve(index, idxs, keys.k1);
			return { idx: r.idx, tier, ambiguous: r.ambiguous, alternatives: r.alternatives };
		};

		// 1. Exact normalized title.
		if (index.k1[keys.k1] !== undefined) return hit("title", index.k1[keys.k1]);

		if (!allows("strong")) return null;

		// 2. Acronym. A capitalised word that merely looks like an acronym
		//    ("PLOS ONE") must be corroborated by the rest of the string,
		//    otherwise it collides with unrelated venues of the same initials.
		let queryTokens = N.significantTokens(keys.k2);
		for (let cand of N.acronymCandidates(query)) {
			let idxs = index.acr[cand.acr];
			if (idxs === undefined) continue;
			let r = hit("acronym", idxs);
			if (r.ambiguous) continue;
			if (!cand.strong && keys.k1 !== cand.acr && keys.k2 !== cand.acr) {
				let entryTokens = N.significantTokens(N.key2(N.key1(index.e[r.idx][0])));
				let shared = false;
				for (let t of queryTokens) {
					if (t !== cand.acr && entryTokens.has(t)) { shared = true; break; }
				}
				if (!shared) continue;
			}
			return r;
		}

		// 3. A known venue title appearing inside a longer proceedings title.
		let phrase = ngramLookup(index.k1, keys.k1, MIN_PHRASE_COVERAGE);
		if (phrase) return hit("phrase", phrase.idxs);

		if (!allows("weak")) return null;

		// 4. Skeleton (filler words and society prefixes dropped).
		if (keys.k2 && index.k2[keys.k2] !== undefined) return hit("skeleton", index.k2[keys.k2]);
		if (keys.k2) {
			let skeleton = ngramLookup(index.k2, keys.k2, MIN_PHRASE_COVERAGE);
			if (skeleton) return hit("skeleton", skeleton.idxs);
		}

		// 5. Last resort: near-identical title (typos, word order, "&" vs "and").
		let lo = keys.k1.length * 0.75, hi = keys.k1.length * 1.33;
		let postings = tokenPostings(index);
		let allKeys = keyList(index);
		let candidates = null;
		for (let tok of keys.k1.split(" ")) {
			let bucket = postings.get(tok);
			if (bucket && (!candidates || bucket.length < candidates.length)) candidates = bucket;
		}
		if (!candidates) return null;

		let bestIdx = -1, bestScore = FUZZY_THRESHOLD;
		for (let ki of candidates) {
			let key = allKeys[ki];
			if (key.length < lo || key.length > hi) continue;
			let score = N.similarity(keys.k1, key);
			if (score > bestScore) { bestScore = score; bestIdx = index.k1[key]; }
		}
		if (bestIdx !== -1) return hit("fuzzy", bestIdx);

		return null;
	}

	function lookupISSN(index, issns) {
		for (let issn of issns || []) {
			if (index.issn[issn] !== undefined) {
				let r = resolve(index, index.issn[issn], "");
				return { idx: r.idx, tier: "issn", ambiguous: r.ambiguous, alternatives: r.alternatives };
			}
		}
		return null;
	}

	function describe(index, hit, kind, sourceMeta) {
		let e = index.e[hit.idx];
		let tier = TIERS[hit.tier];
		let result = {
			source: sourceMeta.id,
			sourceLabel: sourceMeta.label,
			kind: kind,
			title: e[0],
			acronym: e[1],
			rank: e[2],
			note: e[3],
			url: e[4],
			tier: hit.tier,
			tierLabel: tier.label,
			confidence: tier.confidence,
			ambiguous: !!hit.ambiguous,
			alternatives: (hit.alternatives || []).map(i => ({
				title: index.e[i][0], rank: index.e[i][2], acronym: index.e[i][1]
			})),
			edition: kind === "journal" ? sourceMeta.journalEdition : sourceMeta.confEdition
		};
		if (sourceMeta.histories) result.history = sourceMeta.histories[hit.idx];
		return result;
	}

	function create(data) {
		const cache = new Map();
		const rankOrder = data.meta.rankOrder;

		/**
		 * @param {string} sourceID     "core" | "ccf"
		 * @param {string} preferKind   "conf" | "journal"
		 * @param {string[]} venues     candidate venue strings, best first
		 * @param {string[]} issns      normalized ISSNs
		 * @param {boolean} crossKind   also try the other index if nothing matched
		 */
		function matchSource(sourceID, preferKind, venues, issns, crossKind, maxConf) {
			let src = data.sources[sourceID];
			if (!src) return null;
			let kinds = crossKind === false
				? [preferKind]
				: [preferKind, preferKind === "conf" ? "journal" : "conf"];

			for (let kind of kinds) {
				let index = src[kind];
				if (!index) continue;
				// ISSNs are unambiguous, so they win over anything title-based.
				if (kind === "journal" && issns && issns.length) {
					let h = lookupISSN(index, issns);
					if (h) return describe(index, h, kind, src);
				}
				let best = null;
				for (let v of venues) {
					let h = lookupOne(index, v, maxConf);
					if (!h) continue;
					if (!best || TIERS[h.tier].order < TIERS[best.tier].order) best = h;
					if (TIERS[h.tier].order <= 2) break;   // can't do better
				}
				if (best) return describe(index, best, kind, src);
			}
			return null;
		}

		/**
		 * @param {Object} q  { kind, venues[], issns[], sources[], strictness, crossKind }
		 * @returns {Object}  { core: result|null, ccf: result|null, best: result|null }
		 */
		/** "IEEE Trans. Softw. Eng." also gets tried in expanded form. */
		function withExpansions(venues) {
			let out = [], seen = new Set();
			for (let v of venues || []) {
				for (let cand of [v].concat(N.expandAbbreviations(v))) {
					let key = String(cand || "").trim();
					if (key && !seen.has(key)) { seen.add(key); out.push(key); }
				}
			}
			return out;
		}

		function match(q) {
			let sources = q.sources || Object.keys(data.sources);
			q = Object.assign({}, q, { venues: withExpansions(q.venues) });
			let maxConf = STRICTNESS_MAX[q.strictness] !== undefined
				? STRICTNESS_MAX[q.strictness] : STRICTNESS_MAX.normal;
			let cacheKey = JSON.stringify([
				sources, q.kind, q.venues, q.issns, q.strictness, q.crossKind !== false
			]);
			if (cache.has(cacheKey)) return cache.get(cacheKey);

			let out = { results: {}, best: null };
			for (let id of sources) {
				let r = matchSource(id, q.kind || "conf", q.venues || [], q.issns || [],
					q.crossKind, maxConf);
				if (r && CONFIDENCE_RANK[r.confidence] > maxConf) r = null;
				out.results[id] = r;
				if (r && (!out.best || rankWeight(r.rank) < rankWeight(out.best.rank))) out.best = r;
			}
			cache.set(cacheKey, out);
			return out;
		}

		/**
		 * Sort weight, lower is better. Grades come from the table; acceptance
		 * rates are bucketed so that a more selective venue sorts higher, which
		 * is the opposite direction from the number itself.
		 */
		function rankWeight(rank) {
			let w = rankOrder[rank];
			if (w !== undefined) return w;

			let pct = /^([\d.]+)\s*%$/.exec(String(rank || ""));
			if (pct) {
				let v = parseFloat(pct[1]);
				if (v < 10) return 0;
				if (v < 15) return 1;
				if (v < 20) return 2;
				if (v < 25) return 3;
				if (v < 30) return 4;
				if (v < 40) return 5;
				if (v < 50) return 6;
				return 7;
			}
			return 8;
		}

		return { match, rankWeight, clearCache: () => cache.clear(), data };
	}

	return { create, TIERS, CONFIDENCE_RANK };
})();

if (typeof module !== "undefined" && module.exports) {
	module.exports = VenueMatcher;
}
