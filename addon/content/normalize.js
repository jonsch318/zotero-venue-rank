/*
 * Venue string normalization, shared by the build script (Node) and the
 * plugin at runtime (Zotero). Both sides MUST use identical logic, otherwise
 * the pre-built index keys will never be hit.
 */
"use strict";

var VenueNormalize = (function () {
	// Roman numerals used as edition markers ("Volume III", "ICANN XXVII").
	// Single letters (i, v, x) are excluded: too many false positives.
	const ROMAN = new Set([
		"ii", "iii", "iv", "vi", "vii", "viii", "ix", "xi", "xii", "xiii", "xiv",
		"xv", "xvi", "xvii", "xviii", "xix", "xx", "xxi", "xxii", "xxiii", "xxiv",
		"xxv", "xxvi", "xxvii", "xxviii", "xxix", "xxx", "xxxi", "xxxii", "xxxiii",
		"xxxiv", "xxxv", "xl", "xli", "xlii", "xliii", "xliv", "xlv", "xlvi",
		"xlvii", "xlviii", "xlix", "l", "li", "lii", "liii", "liv", "lv"
	]);

	// Dropped when building the skeleton key (K2). Applied to both index and
	// query, so removing a word only ever loses information symmetrically.
	const FILLER = new Set([
		"the", "a", "an", "of", "on", "in", "at", "for", "and", "to", "with",
		"annual", "proceedings", "proceeding", "proc", "companion", "adjunct",
		"extended", "abstract", "abstracts", "part", "volume", "vol", "papers",
		"paper", "track", "main", "revised", "selected", "held", "conjunction",
		"joint",
		// Publisher / society prefixes
		"acm", "ieee", "ifip", "ifac", "usenix", "aaai", "siam", "eurographics",
		"springer", "elsevier", "ercim", "ieeeacm", "acmieee", "isca", "sigs"
	]);

	// Leading "Proceedings of the", "Adjunct Proceedings of", "Record of", ...
	const PROC_PREFIX = /^(?:the\s+)?(?:joint\s+|adjunct\s+|companion\s+(?:of|to)\s+|extended\s+abstracts?\s+(?:of|to)\s+)*(?:proceedings|proceeding|proc|conference\s+record|record|digest|papers)\s+(?:of\s+)?(?:the\s+)?/;
	const PROC_SUFFIX = /\s+(?:conference\s+)?proceedings$/;
	// ACM DL style prefix: "ICSE '22: Proceedings of ..." / "SIGGRAPH 2019: ..."
	const DL_PREFIX = /^([A-Za-z][A-Za-z0-9&/\-. ]{1,24}?)\s*(?:['’]\d{2}|\d{4})?\s*:\s+/;

	function stripDiacritics(s) {
		return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
	}

	/** Lowercase, de-accent, drop punctuation, ordinals, years and roman numerals. */
	function basic(input) {
		let s = stripDiacritics(String(input || "").toLowerCase());
		s = s.replace(/&/g, " and ");
		s = s.replace(/['’`]/g, "");
		s = s.replace(/[^a-z0-9]+/g, " ").trim();
		if (!s) return "";
		let tokens = s.split(" ").filter((t) => {
			if (!t) return false;
			if (/^\d{1,3}(st|nd|rd|th)$/.test(t)) return false;   // 44th
			if (/^\d+$/.test(t)) return false;                     // 2021, 35, 54
			if (ROMAN.has(t)) return false;                        // xxvii
			return true;
		});
		return tokens.join(" ");
	}

	/**
	 * K1: the main key. Structural wrappers ("Proceedings of the ...") removed,
	 * so a proceedings title and the bare venue name collapse onto one key.
	 */
	function key1(input) {
		let raw = String(input || "").trim();
		// Strip an "ACRONYM '22:" style prefix before anything else.
		let m = DL_PREFIX.exec(raw);
		if (m && raw.length - m[0].length > 12) {
			raw = raw.slice(m[0].length);
		}
		// Drop "(ICSE 2021)" / "[Workshop]" groups, as long as text remains.
		let stripped = raw.replace(/[([][^)\]]{0,240}[)\]]/g, " ").trim();
		if (basic(stripped).split(" ").filter(Boolean).length >= 1) raw = stripped;
		let full = basic(raw);
		let s = full;
		let prev = null;
		while (s && s !== prev) {
			prev = s;
			s = s.replace(PROC_PREFIX, "").replace(PROC_SUFFIX, "").trim();
			s = s.replace(/^the\s+/, "");
		}
		// "Proceedings of the IEEE" is a journal, not a wrapper around "IEEE".
		// Keep the wrapper whenever stripping it leaves nothing meaningful.
		if (!s || (s.split(" ").length === 1 && FILLER.has(s))) return full;
		return s;
	}

	/** K2: K1 minus filler words, society prefixes and SIG names. */
	function key2(k1) {
		if (!k1) return "";
		return k1
			.split(" ")
			.filter(t => t && !FILLER.has(t) && !/^sig[a-z]{2,}$/.test(t))
			.join(" ");
	}

	/** Both keys for one string. */
	function keys(input) {
		let k1 = key1(input);
		return { k1: k1, k2: key2(k1) };
	}

	/**
	 * Acronym candidates, best first, as { acr, strong } -- `strong` marks the
	 * ones taken from a bracket or an "ICSE '22:" prefix, where the string is
	 * unambiguously naming a venue rather than just happening to be capitalised.
	 */
	// Publisher/society tokens and other all-caps noise that are never venue
	// acronyms on their own.
	const ACRONYM_STOP = new Set([
		"ieee", "acm", "ifip", "ifac", "usenix", "springer", "elsevier",
		"lncs", "lnai", "isbn", "issn", "doi", "pdf", "url", "usa", "uk",
		"eds", "vol", "pp", "sig", "the", "and", "for", "with", "part", "vols",
		"proceedings", "conference", "workshop", "symposium", "journal", "www2"
	]);

	function acronymCandidates(input) {
		let raw = String(input || "");
		let out = [];
		let seen = new Set();
		let push = (tok, strong) => {
			if (!tok) return;
			let t = tok.replace(/['’]\d{2}$/, "").replace(/[-–]?\d{1,4}$/, "")
				.replace(/[^A-Za-z0-9+\-]/g, "");
			if (t.length < 3 || t.length > 12) return;
			let low = t.toLowerCase();
			if (ACRONYM_STOP.has(low)) return;
			if (seen.has(low)) return;
			seen.add(low);
			out.push({ acr: low, strong: !!strong });
		};
		// Parenthesised: "(ICSE 2021)", "[CHI '22]"
		let re = /[([]([^)\]]{2,40})[)\]]/g, m;
		while ((m = re.exec(raw))) {
			let inner = m[1].trim();
			for (let tok of inner.split(/[\s,/]+/)) push(tok, true);
		}
		// "ICSE '22: Proceedings of ..." style prefix
		let dl = DL_PREFIX.exec(raw.trim());
		if (dl) for (let tok of dl[1].split(/[\s,/]+/)) push(tok, true);
		// Free-standing capitalised tokens with >= 2 capitals (ICSE, NeurIPS, WWW)
		for (let tok of raw.split(/[^A-Za-z0-9'’+\-]+/)) {
			let core = tok.replace(/['’]\d{2}$/, "");
			if (/^[A-Za-z0-9+\-]{3,12}$/.test(core) && (core.match(/[A-Z]/g) || []).length >= 2) {
				push(core, false);
			}
		}
		return out;
	}

	/** Dice coefficient over token bigrams; used for the last-resort fuzzy tier. */
	const GENERIC_TOKENS = new Set([
		"conference", "workshop", "symposium", "journal", "transactions",
		"international", "meeting", "letters", "review", "reviews", "society",
		"computing", "computer", "science", "sciences", "systems", "research"
	]);

	/** Tokens of `k2` that actually identify a venue. */
	function significantTokens(k2) {
		return new Set(String(k2 || "").split(" ")
			.filter(t => t && !GENERIC_TOKENS.has(t)));
	}

	function similarity(a, b) {
		if (!a || !b) return 0;
		if (a === b) return 1;
		let ta = a.split(" "), tb = b.split(" ");
		if (ta.length < 2 || tb.length < 2) {
			let sa = new Set(ta), sb = new Set(tb);
			let inter = 0;
			for (let t of sa) if (sb.has(t)) inter++;
			return (2 * inter) / (sa.size + sb.size);
		}
		let bigrams = (t) => {
			let s = new Set();
			for (let i = 0; i < t.length - 1; i++) s.add(t[i] + " " + t[i + 1]);
			return s;
		};
		let ba = bigrams(ta), bb = bigrams(tb);
		let inter = 0;
		for (let g of ba) if (bb.has(g)) inter++;
		return (2 * inter) / (ba.size + bb.size);
	}

	/** True if `needle` occurs in `haystack` on whole-token boundaries. */
	function containsPhrase(haystack, needle) {
		if (!haystack || !needle || needle.length > haystack.length) return false;
		let idx = haystack.indexOf(needle);
		while (idx !== -1) {
			let startOK = idx === 0 || haystack[idx - 1] === " ";
			let end = idx + needle.length;
			let endOK = end === haystack.length || haystack[end] === " ";
			if (startOK && endOK) return true;
			idx = haystack.indexOf(needle, idx + 1);
		}
		return false;
	}

	// Common ISO-4 style journal abbreviations. A few are genuinely ambiguous
	// (Comput. = Computing or Computer), so those expand to several variants.
	const ABBREV = {
		trans: ["transactions"], j: ["journal"], jnl: ["journal"],
		int: ["international"], conf: ["conference"], proc: ["proceedings"],
		syst: ["systems"], sci: ["science"], eng: ["engineering"],
		softw: ["software"], soft: ["software"], netw: ["networks", "networking"],
		commun: ["communications"], comm: ["communications"], inf: ["information"],
		technol: ["technology"], tech: ["technology"], manag: ["management"],
		appl: ["applications", "applied"], res: ["research"], lett: ["letters"],
		adv: ["advances"], arch: ["architecture"], autom: ["automation"],
		multimed: ["multimedia"], vis: ["vision"], graph: ["graphics"],
		robot: ["robotics"], intell: ["intelligence"], anal: ["analysis"],
		mach: ["machine"], knowl: ["knowledge"], distrib: ["distributed"],
		parallel: ["parallel"], comput: ["computing", "computer"],
		electron: ["electronics"], eval: ["evaluation"], perform: ["performance"],
		secur: ["security"], softwareeng: ["software engineering"],
		symp: ["symposium"], ann: ["annual"], assoc: ["association"],
		lang: ["languages"], program: ["programming"], model: ["modeling"],
		simul: ["simulation"], visual: ["visualization"], med: ["medical"],
		biomed: ["biomedical"], bioinform: ["bioinformatics"], stat: ["statistical"],
		numer: ["numerical"], discret: ["discrete"], algorithm: ["algorithms"],
		surv: ["surveys"], pract: ["practice"], theor: ["theory"],
		found: ["foundations"], princ: ["principles"], des: ["design"],
		impl: ["implementation"], inform: ["information"], electr: ["electrical"],
		artif: ["artificial"], hum: ["human"], interact: ["interaction"],
		ubiquitous: ["ubiquitous"], wirel: ["wireless"], mob: ["mobile"],
		embed: ["embedded"], real: ["real"], oper: ["operating"], rev: ["review"]
	};

	const MAX_VARIANTS = 6;

	/**
	 * Expand "IEEE Trans. Softw. Eng." into full-word variants. Returns [] when
	 * the string contains no recognisable abbreviation.
	 */
	function expandAbbreviations(input) {
		let raw = String(input || "");
		if (!/[a-z]\./i.test(raw)) return [];
		let tokens = raw.split(/(\s+)/);
		let variants = [""];
		let changed = false;
		for (let tok of tokens) {
			let m = /^([A-Za-z]+)\.$/.exec(tok);
			let options = null;
			if (m) {
				let exp = ABBREV[m[1].toLowerCase()];
				if (exp) {
					changed = true;
					options = exp.map(e => m[1][0] === m[1][0].toUpperCase()
						? e.replace(/\b[a-z]/g, c => c.toUpperCase()) : e);
				}
			}
			if (!options) options = [tok.replace(/^([A-Za-z]+)\.$/, "$1")];
			let next = [];
			for (let base of variants) {
				for (let opt of options) {
					if (next.length < MAX_VARIANTS) next.push(base + opt);
				}
			}
			variants = next;
		}
		return changed ? variants.map(v => v.replace(/\s+/g, " ").trim()).filter(Boolean) : [];
	}

	function normalizeISSN(input) {
		let s = String(input || "").toUpperCase().replace(/[^0-9X]/g, "");
		return s.length === 8 ? s : "";
	}

	/** An ISSN field may hold several ISSNs: "0360-0300, 1557-7341". */
	function extractISSNs(input) {
		let out = [];
		let re = /\d{4}\s*-?\s*\d{3}[\dxX]/g, m;
		while ((m = re.exec(String(input || "")))) {
			let n = normalizeISSN(m[0]);
			if (n && !out.includes(n)) out.push(n);
		}
		return out;
	}

	return {
		basic, key1, key2, keys, acronymCandidates,
		similarity, containsPhrase, normalizeISSN, extractISSNs, expandAbbreviations,
		significantTokens,
		FILLER, ROMAN, ACRONYM_STOP
	};
})();

if (typeof module !== "undefined" && module.exports) {
	module.exports = VenueNormalize;
}
