/* Build the matcher indexes from source text in both Zotero and Node. */
"use strict";

var VenueDataCompiler = (() => {
	const N = typeof VenueNormalize !== "undefined" ? VenueNormalize : require("./normalize.js");

	function compile(files, { bundled, log = () => {} } = {}) {
		const inputs = new Set(bundled?.meta.inputs);
		function sourceFile(id) {
			const file = files[id] || bundled?.localSupport?.[id];
			if (file) inputs.add(file.filename);
			return file;
		}

		function sourceRows(file, delimiter) {
			return file ? parseCSV(file.text, delimiter) : [];
		}

		/* ------------------------------------------------------------------ CSV -- */

		function parseCSV(text, delimiter) {
			return Array.from(csvRows(text, delimiter));
		}

		function* csvRows(text, delimiter = ",") {
			if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);   // BOM
			let row = [], field = "", inQuotes = false;
			for (let i = 0; i < text.length; i++) {
				let c = text[i];
				if (inQuotes) {
					if (c === '"') {
						if (text[i + 1] === '"') { field += '"'; i++; }
						else inQuotes = false;
					}
					else field += c;
				}
				else if (c === '"') inQuotes = true;
				else if (c === delimiter) { row.push(field); field = ""; }
				else if (c === "\n") {
					row.push(field);
					if (row.some(f => f.trim() !== "")) yield row;
					row = [];
					field = "";
				}
				else if (c !== "\r") field += c;
			}
			row.push(field);
			if (row.some(f => f.trim() !== "")) yield row;
		}

		/* -------------------------------------------------------------- ranks --- */

		// Canonical rank label + sort weight. Lower weight = better venue.
		const RANK_ORDER = {
			"A*": 0, "A": 1, "B": 2, "C": 3,
			// SCImago quartiles: a different scale, roughly aligned for sorting only.
			"Q1": 1, "Q2": 2, "Q3": 3, "Q4": 4,
			"Australasian A": 4, "Australasian B": 4, "Australasian C": 4,
			"National": 5, "Regional": 5,
			"Multiconference": 6, "Journal Published": 6, "Survey/Review": 6,
			"Not primarily CS": 7, "Unranked": 7
		};

		function canonicalRank(raw) {
			let s = String(raw || "").trim();
			if (!s) return null;
			let low = s.toLowerCase().replace(/\s+/g, " ");

			if (low === "a*" || low === "a star") return { rank: "A*", note: "" };
			if (/^q[1-4]$/.test(low)) return { rank: low.toUpperCase(), note: "" };
			if (low === "a" || low === "b" || low === "c") return { rank: s.toUpperCase(), note: "" };

			let aus = /^australasian\s*([abc*]+)$/.exec(low);
			if (aus) return { rank: "Australasian " + aus[1].toUpperCase(), note: "" };

			let nat = /^national[\s:/(-]*(.*?)[)\s]*$/.exec(low);
			if (nat) return { rank: "National", note: titleCaseRegion(nat[1]) };

			let reg = /^regional[\s:/(-]*(.*?)[)\s]*$/.exec(low);
			if (reg) return { rank: "Regional", note: titleCaseRegion(reg[1]) };

			if (/^multiconference/.test(low)) return { rank: "Multiconference", note: "" };
			if (/journal published/.test(low)) return { rank: "Journal Published", note: "" };
			if (/survey|review/.test(low)) return { rank: "Survey/Review", note: "" };
			if (/not primarily cs/.test(low)) return { rank: "Not primarily CS", note: "" };
			if (/^unranked|^not ranked/.test(low)) {
				let note = low.replace(/^unranked[:\s]*|^not ranked[:\s]*/, "").trim();
				return { rank: "Unranked", note: titleCaseRegion(note) };
			}
			// Anything unexpected is kept verbatim so no information is silently lost.
			return { rank: s, note: "" };
		}

		function titleCaseRegion(s) {
			s = String(s || "").trim();
			if (!s) return "";
			const UP = { usa: "USA", uk: "UK", "s. korea": "South Korea", korea: "Korea" };
			if (UP[s]) return UP[s];
			return s.replace(/\b[a-z]/g, c => c.toUpperCase());
		}

		/* -------------------------------------------------------------- index --- */

		function newIndex() {
			return { e: [], k1: {}, k2: {}, acr: {}, issn: {} };
		}

		function addToMap(map, key, idx) {
			if (!key) return;
			if (map[key] === undefined) map[key] = idx;
			else if (Array.isArray(map[key])) { if (!map[key].includes(idx)) map[key].push(idx); }
			else if (map[key] !== idx) map[key] = [map[key], idx];
		}

		/**
		 * entry: { title, acronym, rank, note, url, issns[] }
		 * Stored positionally to keep the generated file small:
		 *   [title, acronym, rank, note, url]
		 */
		function addEntry(index, entry) {
			let idx = index.e.length;
			index.e.push([
				entry.title, entry.acronym || "", entry.rank, entry.note || "", entry.url || ""
			]);

			let keys = N.keys(entry.title);
			addToMap(index.k1, keys.k1, idx);
			if (keys.k2 && keys.k2 !== keys.k1) addToMap(index.k2, keys.k2, idx);

			// The acronym is often the venue's everyday name ("CHI", "NeurIPS"), and
			// sometimes the only thing that appears in an item's fields.
			if (entry.acronym) {
				let a = entry.acronym.toLowerCase().replace(/[^a-z0-9+\-]/g, "");
				if (a.length >= 2 && !N.ACRONYM_STOP.has(a)) addToMap(index.acr, a, idx);
				// "ACM CHI Conference ..." -> also index the acronym as a title key so a
				// bare acronym in proceedingsTitle resolves.
				let ak = N.key1(entry.acronym);
				if (ak && ak !== keys.k1 && ak.split(" ").length > 1) addToMap(index.k1, ak, idx);
			}
			for (let issn of entry.issns || []) addToMap(index.issn, issn, idx);
			addAliases(index, idx, entry);
			return idx;
		}

		/* ------------------------------------------------------------ aliases -- */

		/**
		 * CORE titles carry editorial notes in parentheses that hide former names:
		 *   "Advances in Neural Information Processing Systems (was NIPS)"
		 *   "Extended Semantic Web Conference (was European Semantic Web Conference)"
		 *   "... (previously the International Conference on Multiagent Systems, ICMAS)"
		 * Mine those for extra lookup keys.
		 */
		function extractInlineAliases(title) {
			let titles = [], acronyms = [];
			let re = /[(\[]([^)\]]{2,240})[)\]]/g, m;
			while ((m = re.exec(title))) {
				let inner = m[1].trim();
				// Former names
				let alt = /^(?:was|formerly|previously|renamed from|changed from|now|also known as|aka)\s+(?:the\s+)?(.+)$/i.exec(inner);
				if (alt) {
					let name = alt[1]
						.split(/;|,\s*(?:changed|renamed|removed|duplicate|merged|combined)\b/i)[0]
						.replace(/\s+in\s+(19|20)\d\d\s*$/i, "")
						.trim();
					if (name.split(/\s+/).length >= 2) titles.push(name);
				}
				// Bare acronyms mentioned anywhere in the note ("ICMAS", "ESEC/FSE")
				for (let tok of inner.split(/[\s,;/()]+/)) {
					let t = tok.replace(/[^A-Za-z0-9+\-]/g, "");
					if (/^[A-Z][A-Za-z0-9+\-]{2,11}$/.test(t) && (t.match(/[A-Z]/g) || []).length >= 2) {
						acronyms.push(t);
					}
				}
			}
			return { titles, acronyms };
		}

		/** Curated alias table (data-sources/aliases.json), applied by acronym. */
		function loadCuratedAliases() {
			let file = sourceFile("aliases");
			if (!file) return new Map();
			try {
				let raw = JSON.parse(file.text);
				let map = new Map();
				for (let a of raw.aliases || []) {
					let key = String(a.acronym || "").toLowerCase();
					if (!key) continue;
					map.set(key, (map.get(key) || []).concat(a.titles || []));
				}
				return map;
			}
			catch (e) {
				log("Could not read curated aliases. " + e.message);
				return new Map();
			}
		}

		const CURATED = loadCuratedAliases();

		/** Register extra lookup keys for an entry that is already in the index. */
		function addAliases(index, idx, entry) {
			let inline = extractInlineAliases(entry.title);
			let titles = inline.titles.slice();
			let acronyms = inline.acronyms.slice();
			if (entry.acronym) {
				titles = titles.concat(CURATED.get(entry.acronym.toLowerCase()) || []);
			}
			for (let t of titles) {
				let k = N.keys(t);
				if (k.k1) addToMap(index.k1, k.k1, idx);
				if (k.k2 && k.k2 !== k.k1) addToMap(index.k2, k.k2, idx);
			}
			for (let a of acronyms) {
				let low = a.toLowerCase();
				if (low.length >= 3 && !N.ACRONYM_STOP.has(low)) addToMap(index.acr, low, idx);
			}
		}

		/* ------------------------------------------------------------- sources -- */

		function buildCORE() {
			let conferences = sourceFile("coreConferences");
			let journals = sourceFile("coreJournals");
			if (!conferences && !journals) return null;
			// data-sources/core-conferences.csv (headerless CORE portal export):
			//   id, title, acronym, source, rank, has-changed, for1, for2, for3
			let confRows = sourceRows(conferences);
			let conf = newIndex();
			let editions = new Set();
			for (let r of confRows) {
				if (r.length < 5) continue;
				let title = r[1].trim();
				let c = canonicalRank(r[4]);
				if (!title || !c) continue;
				editions.add(r[3].trim());
				addEntry(conf, {
					title, acronym: r[2].trim(), rank: c.rank, note: c.note
				});
			}
			if (conferences && !conf.e.length) throw new Error("No conference rankings in " + conferences.filename);

			// data-sources/core-journals.csv (has a header row):
			//   id,title,source,rank,has changed?,for1..3,ISSN1..4
			let jRows = sourceRows(journals);
			let head = (jRows.shift() || []).map(h => h.trim().toLowerCase());
			let col = (name) => head.indexOf(name);
			let jTitle = col("title"), jRank = col("rank"), jSource = col("source");
			let issnCols = head.map((h, i) => /^issn/.test(h) ? i : -1).filter(i => i >= 0);
			let journal = newIndex();
			let jEditions = new Set();
			for (let r of jRows) {
				let title = (r[jTitle] || "").trim();
				let c = canonicalRank(r[jRank]);
				if (!title || !c) continue;
				jEditions.add((r[jSource] || "").trim());
				let issns = [];
				for (let i of issnCols) {
					let n = N.normalizeISSN(r[i]);
					if (n && !issns.includes(n)) issns.push(n);
				}
				addEntry(journal, { title, rank: c.rank, note: c.note, issns });
			}
			if (journals && !journal.e.length) throw new Error("No journal rankings in " + journals.filename);

			return {
				id: "core",
				label: "CORE",
				confEdition: [...editions].filter(Boolean).sort().join(", "),
				journalEdition: [...jEditions].filter(Boolean).sort().join(", "),
				url: "https://portal.core.edu.au/",
				conf, journal
			};
		}

		function buildCCF() {
			let file = sourceFile("ccfCatalog");
			if (!file) return null;
			let cat = JSON.parse(file.text);

			// ccf-deadlines supplies clean acronyms; the PDF extraction misses some.
			let aliases = new Map();   // normalized title -> acronym
			let byDblp = new Map();    // dblp key -> acronym
			try {
				let deadlines = sourceFile("ccfAcronyms");
				for (let e of deadlines ? JSON.parse(deadlines.text) : []) {
					if (e.name) aliases.set(N.key1(e.name), e.acronym);
					if (e.dblp) byDblp.set(e.dblp.toLowerCase(), e.acronym);
				}
			}
			catch (e) { /* optional source */ }

			let conf = newIndex(), journal = newIndex();
			for (let row of cat) {
				let title = String(row.full_name || "").trim();
				let c = canonicalRank(row.rank);
				if (!title || !c) continue;
				let acronym = String(row.abbr || "").trim();
				if (!acronym) {
					let dblpKey = (String(row.url || "").match(/db\/(?:conf|journals)\/([^/]+)/) || [])[1];
					acronym = (dblpKey && byDblp.get(dblpKey.toLowerCase()))
						|| aliases.get(N.key1(title)) || "";
				}
				let index = row.type === "期刊" ? journal : conf;
				addEntry(index, {
					title, acronym, rank: c.rank, note: "", url: String(row.url || "").trim()
				});
			}
			if (!conf.e.length && !journal.e.length) throw new Error("No CCF rankings in " + file.filename);

			return {
				id: "ccf",
				label: "CCF",
				confEdition: "7th edition (2026-03)",
				journalEdition: "7th edition (2026-03)",
				url: "https://www.ccf.org.cn/Academic_Evaluation/By_category/",
				conf, journal
			};
		}

		/**
		 * SCImago Journal Rank. The export is semicolon-separated with European
		 * decimals, and has to be downloaded by hand: scimagojr.com sits behind a bot
		 * challenge, so tools/fetch-sources.sh cannot refresh it.
		 *
		 * Every row carries ISSNs, which makes this the most reliable source of the
		 * three -- and the only one that covers fields outside computer science.
		 */
		function buildSJR() {
			let file = sourceFile("sjr");
			if (!file) return null;

			let rows = csvRows(file.text, ";");
			let head = (rows.next().value || []).map(h => h.trim());
			let col = name => head.indexOf(name);
			let cTitle = col("Title"), cType = col("Type"), cIssn = col("Issn"),
				cRank = col("SJR Best Quartile"), cSJR = col("SJR");
			if (cTitle < 0 || cRank < 0) {
				throw new Error("unexpected SCImago columns: " + head.join(", "));
			}

			let conf = newIndex(), journal = newIndex();
			for (let r of rows) {
				let title = (r[cTitle] || "").trim().replace(/^"|"$/g, "");
				let type = (r[cType] || "").trim().toLowerCase();

				// SCImago does not assign quartiles to conference proceedings -- all 688
				// such rows are "-" -- so there is nothing to show for them. Conferences
				// are covered by CORE and CCF instead.
				if (type === "conference and proceedings") continue;

				let c = canonicalRank(r[cRank]);
				if (!title || !c) continue;
				if (c.rank === "-" || c.rank === "Unranked") continue;

				// "104,065" -> "104.07"; the score is what distinguishes journals
				// inside the same quartile, so it is worth the extra bytes.
				let sjr = (r[cSJR] || "").trim().replace(",", ".");
				let note = sjr ? "SJR " + (Math.round(parseFloat(sjr) * 100) / 100) : "";

				let issns = [];
				for (let part of String(r[cIssn] || "").split(/[,;]/)) {
					let n = N.normalizeISSN(part);
					if (n && !issns.includes(n)) issns.push(n);
				}
				addEntry(journal, { title, rank: c.rank, note, issns });
			}

			return {
				id: "sjr",
				label: "SJR",
				confEdition: "",
				journalEdition: ["SCImago", /^scimagojr (\d{4})\.csv$/.exec(file.filename)?.[1]].filter(Boolean).join(" "),
				url: "https://www.scimagojr.com/journalrank.php",
				conf, journal
			};
		}

		function buildNorwegianRegister() {
			let csv = sourceFile("norwegian");
			if (!csv) return null;
			let rows = parseCSV(csv.text, ";");
			let head = rows.shift();
			let yearColumn = head.findIndex(h => /^Level \d{4}$/.test(h));
			if (yearColumn < 0) throw new Error("Missing Norwegian Register level column");
			let col = name => head.indexOf(name);
			let journal = newIndex();
			let url = "https://kanalregister.hkdir.no/en";

			for (let row of rows) {
				// Proceedings-series levels describe the serial, not individual events.
				if (row[col("Conference Proceedings")] === "1") continue;
				let level = row[yearColumn];
				if (!/^[012X]$/.test(level)) continue;
				let original = row[col("Original Title")];
				let title = row[col("International Title")] || original;
				let issns = N.extractISSNs(row[col("Print ISSN")] + " " + row[col("Online ISSN")]);
				if (!title || !issns.length) continue;
				let idx = addEntry(journal, {
					title, issns, rank: level === "X" ? "Level X" : "Level " + level,
					note: row[col("NPI Scientific Field")],
					url: url + "/tidsskrift?id=" + row[col("journal_id")]
				});
				if (original && original !== title) {
					let keys = N.keys(original);
					addToMap(journal.k1, keys.k1, idx);
					if (keys.k2 !== keys.k1) addToMap(journal.k2, keys.k2, idx);
				}
			}
			return {
				id: "norwegian",
				label: "Norwegian Register",
				shortLabel: "NPI",
				rankOrder: { "Level 2": 0, "Level 1": 1, "Level 0": 2, "Level X": 3 },
				url,
				confEdition: "",
				journalEdition: head[yearColumn].slice(6),
				conf: newIndex(), journal
			};
		}

		// Different databases use these labels for the same conference series.
		const ACCEPT_ACRONYMS = {
			"FSE-ESEC": "FSE",
			"IEEE S&P": "Oakland",
			"KDD": "SIGKDD"
		};

		/** Merge one set of counts per conference edition, in database priority order. */
		function buildAcceptRates() {
			let byAcronym = new Map();   // acronym -> { name, years: Map<year, {...}> }
			let datasets = new Set();

			let add = (rawAcronym, name, year, accepted, submitted, dataset, url, fallback) => {
				let original = rawAcronym?.trim();
				if (!original || !Number.isInteger(year) || year < 1900) return;
				// csconferences uses zero for incomplete counts in some submission rounds.
				if (!Number.isInteger(accepted) || !Number.isInteger(submitted)
					|| accepted < 1 || submitted < 1 || accepted > submitted) return;
				let acronym = ACCEPT_ACRONYMS[original.toUpperCase()] || original;
				let key = acronym.toUpperCase();
				let entry = byAcronym.get(key);
				if (!entry) byAcronym.set(key, entry = { acronym, name: "", aliases: new Set(), years: new Map() });
				if (original.toUpperCase() !== key) entry.aliases.add(original);
				if (name && !entry.name) entry.name = name;
				// Later sources do not overwrite an existing figure for the same year.
				if (!entry.years.has(year)) {
					datasets.add(dataset);
					entry.years.set(year, {
						year, accepted, submitted, dataset,
						rate: (100 * accepted / submitted).toFixed(1) + "%",
						url: /^https?:\/\//i.test(url || "") ? url : fallback
					});
				}
			};

			let ccfFile = sourceFile("ccfAcceptance");
			if (ccfFile) {
				for (let v of JSON.parse(ccfFile.text)) {
					for (let y of v.years || []) {
						add(v.acronym, v.name, y.year, y.accepted, y.submitted, "ccf-deadlines",
							y.source, "https://github.com/ccfddl/ccf-deadlines/tree/main/accept_rates");
					}
				}
			}

			let csFile = sourceFile("csconferences");
			if (csFile) {
				let rows = parseCSV(csFile.text);
				let head = rows.shift().map(h => h.trim());
				let iConf = head.indexOf("Conference"), iYear = head.indexOf("Year");
				let iAcc = head.indexOf("Accepted"), iSub = head.indexOf("Submitted");
				let iSrc = head.indexOf("Source");
				for (let r of rows) {
					add(r[iConf], "", Number(r[iYear]), Number(r[iAcc]),
						Number(r[iSub]), "csconferences", r[iSrc],
						"https://github.com/emeryberger/csconferences");
				}
			}

			let openAccept = sourceFile("openAccept");
			if (openAccept) {
				let snapshot = JSON.parse(openAccept.text);
				let base = "https://github.com/OpenAccept/openaccept-metadata/blob/" + snapshot.revision + "/";
				for (let v of snapshot.venues) {
					for (let y of v.years) {
						add(v.acronym, v.name, y.year, y.accepted, y.submitted, "OpenAccept",
							y.source, base + v.path);
					}
				}
			}

			if (!byAcronym.size) return null;

			let conf = newIndex();
			let histories = [];
			let latestYear = 0;
			for (let v of byAcronym.values()) {
				let years = [...v.years.values()].sort((a, b) => b.year - a.year);
				let latest = years[0];
				latestYear = Math.max(latestYear, latest.year);

				// Recent history, so a single unusual year is visible as such.
				let history = years.slice(0, 3)
					.map(y => `${y.year}: ${y.rate} (${y.accepted}/${y.submitted})`)
					.join(" · ");

				let idx = addEntry(conf, {
					title: v.name || v.acronym,
					acronym: v.acronym,
					rank: latest.rate,
					note: history,
					url: latest.url
				});
				for (let alias of v.aliases) {
					let acronym = alias.toLowerCase().replace(/[^a-z0-9+\-]/g, "");
					if (!N.ACRONYM_STOP.has(acronym)) addToMap(conf.acr, acronym, idx);
					addToMap(conf.k1, N.key1(alias), idx);
					addAliases(conf, idx, { title: v.name || v.acronym, acronym: alias });
				}
				histories.push(years);
			}

			return {
				id: "accept",
				label: "Accept.",
				metric: true,
				confEdition: [...datasets].join(" + ") + ", to " + latestYear,
				journalEdition: "",
				url: "https://openaccept.org/",
				conf, journal: newIndex(), histories
			};
		}


		const core = buildCORE() || bundled?.sources.core;
		const ccf = buildCCF() || bundled?.sources.ccf;
		const sjr = buildSJR() || bundled?.sources.sjr;
		const norwegian = buildNorwegianRegister() || bundled?.sources.norwegian;
		const accept = files.ccfAcceptance || files.csconferences || files.openAccept || !bundled
			? buildAcceptRates() : bundled.sources.accept;

		const sources = {};
		for (const source of [core, ccf, sjr, norwegian, accept]) {
			if (source) sources[source.id] = source;
		}
		return {
			meta: {
				built: new Date().toISOString().slice(0, 10),
				profile: bundled ? "local" : "public",
				inputs: [...inputs],
				rankOrder: RANK_ORDER
			},
			sources
		};
	}

	return { compile };
})();

if (typeof module !== "undefined" && module.exports) module.exports = VenueDataCompiler;
