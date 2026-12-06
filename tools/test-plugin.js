#!/usr/bin/env node
/*
 * Smoke test: loads the plugin the way Zotero does, against stubbed Zotero and
 * DOM APIs, and drives the code paths that Zotero would drive.
 *
 *   node tools/test-plugin.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "addon");
const failures = [];
const notes = [];

const checks = [];
function check(label, fn) {
	checks.push({ label, fn });
}

async function runChecks() {
	for (let { label, fn } of checks) {
		try {
			let extra = await fn();
			notes.push("ok   " + label + (extra ? " — " + extra : ""));
		}
		catch (e) {
			failures.push(label + ": " + (e && e.stack
				? e.stack.split("\n").slice(0, 3).join(" | ") : e));
		}
	}
}

/* --------------------------------------------------------------- DOM ----- */

class FakeClassList {
	constructor(el) { this.el = el; }
	add(...c) { this.el.classes.push(...c); }
	remove(c) { this.el.classes = this.el.classes.filter(x => x !== c); }
	contains(c) { return this.el.classes.includes(c); }
}

class FakeElement {
	constructor(doc, tag) {
		this.ownerDocument = doc;
		this.tagName = tag;
		this.children = [];
		this.attrs = {};
		this.classes = [];
		this.listeners = {};
		this._text = "";
		this.classList = new FakeClassList(this);
	}
	set id(v) { this.attrs.id = String(v); }
	get id() { return this.attrs.id || ""; }
	set className(v) { this.classes = String(v).split(/\s+/).filter(Boolean); }
	get className() { return this.classes.join(" "); }
	set textContent(v) { this._text = String(v); this.children = []; }
	get textContent() {
		return this._text + this.children.map(c => c.textContent).join("");
	}
	appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
	append(...c) { for (let n of c) this.appendChild(n); }
	replaceChildren(...c) {
		this.children = [];
		this._text = "";
		for (let n of c) this.appendChild(n);
	}
	remove() {
		if (!this.parentNode) return;
		this.parentNode.children = this.parentNode.children.filter(c => c !== this);
		this.parentNode = null;
	}
	setAttribute(k, v) { this.attrs[k] = String(v); }
	getAttribute(k) { return this.attrs[k]; }
	addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
	querySelector(sel) {
		let all = this.querySelectorAll(sel);
		return all.length ? all[0] : null;
	}
	querySelectorAll(sel) {
		// Only the selectors the plugin actually uses.
		let out = [];
		let want = (el) => {
			if (sel.startsWith("#")) return el.attrs.id === sel.slice(1);
			if (sel.startsWith("style[")) return el.tagName === "style" && "data-venue-ranking" in el.attrs;
			return false;
		};
		let walk = (el) => {
			for (let c of el.children) { if (want(c)) out.push(c); walk(c); }
		};
		walk(this);
		return out;
	}
}

/** Fire the listeners a FakeElement collected for an event. */
function click(el) {
	for (let fn of (el.listeners.click || [])) fn({ preventDefault() {} });
}

function findButton(el) {
	if (el.tagName === "button") return el;
	for (let child of el.children) {
		let found = findButton(child);
		if (found) return found;
	}
	return null;
}

function fakeDocument() {
	let doc = new FakeElement(null, "#document");
	doc.ownerDocument = doc;
	doc.createElement = tag => new FakeElement(doc, tag);
	doc.createElementNS = (_ns, tag) => new FakeElement(doc, tag);
	doc.createXULElement = tag => new FakeElement(doc, tag);
	doc.getElementById = id => doc.querySelector("#" + id);
	doc.documentElement = new FakeElement(doc, "html");
	doc.appendChild(doc.documentElement);
	return doc;
}

/* ------------------------------------------------------------ Zotero ----- */

const prefs = new Map();
for (let line of fs.readFileSync(path.join(ROOT, "prefs.js"), "utf8").split("\n")) {
	let m = /^pref\("([^"]+)",\s*(.+)\);\s*$/.exec(line.trim());
	if (m) prefs.set(m[1], JSON.parse(m[2].replace(/^'(.*)'$/, '"$1"')));
}

const registered = {
	columns: [], sections: [], menus: [], panes: [], notifiers: [], prefObservers: []
};

const doc = fakeDocument();
const fakeWindow = {
	document: doc,
	ZoteroPane: { itemsView: { invalidateRowCache() {}, tree: { invalidate() {} } } },
	MozXULElement: { insertFTLIfNeeded() {} }
};

const Zotero = {
	debug() {},
	warn() {},
	logError(e) { failures.push("Zotero.logError: " + (e && e.stack || e)); },
	launchURL() {},
	getMainWindow: () => fakeWindow,
	getMainWindows: () => [fakeWindow],
	Prefs: {
		get: (key, _global) => prefs.get(key),
		set: (key, value) => prefs.set(key, value),
		registerObserver: (name, handler) => {
			registered.prefObservers.push({ name, handler });
			return Symbol(name);
		},
		unregisterObserver() {}
	},
	ItemTypes: { getName: id => id },
	Date: { strToDate: value => ({ year: /\b\d{4}\b/.exec(value)?.[0] }) },
	ItemTreeManager: {
		registerColumn(opt) { registered.columns.push(opt); return opt.dataKey; },
		unregisterColumn() { return true; },
		refreshColumns() {}
	},
	ItemPaneManager: {
		registerSection(opt) { registered.sections.push(opt); return opt.paneID; },
		unregisterSection() { return true; }
	},
	MenuManager: {
		registerMenu(opt) { registered.menus.push(opt); return opt.menuID; },
		unregisterMenu() { return true; }
	},
	PreferencePanes: {
		register(opt) { registered.panes.push(opt); return Promise.resolve(opt.id); }
	},
	Notifier: {
		registerObserver(observer, types, id) {
			registered.notifiers.push({ observer, types, id });
			return "notifier-1";
		},
		unregisterObserver() {}
	},
	DB: { executeTransaction: fn => fn() },
	Promise: { delay: () => Promise.resolve() },
	DataDirectory: { dir: "/tmp/venue-ranking-test" },
	File: {
		async getContentsAsync(path) {
			if (!(path in fakeFiles)) throw new Error("ENOENT " + path);
			return fakeFiles[path];
		},
		async putContentsAsync(path, contents) {
			fakeFiles[path] = contents;
		}
	},
	HTTP: {
		requests: [],
		async request(method, url, _options) {
			this.requests.push(url);
			for (let [pattern, body] of Object.entries(fakeResponses)) {
				if (url.includes(pattern)) return { status: 200, response: body };
			}
			return { status: 404, response: null };
		}
	},
	Items: { getAsync: async ids => ids.map(id => makeItem(id, {})) },
	Utilities: { Internal: { copyTextToClipboard(text) { Zotero._clipboard = text; } } },
	ProgressWindow: function () {
		this.changeHeadline = () => {};
		this.addDescription = () => {};
		this.show = () => {};
		this.startCloseTimer = () => {};
	}
};

const fakeFiles = {};
const fakeResponses = {
	"/works/doi:10.1145/3597503.3639187": {
		id: "https://openalex.org/W4392021973",
		display_name: "Using an LLM to Help With Code Understanding",
		publication_year: 2024,
		cited_by_count: 327,
		fwci: 157.8878,
		citation_normalized_percentile: { value: 1.0, is_in_top_1_percent: true, is_in_top_10_percent: true },
		primary_location: { source: { display_name: "International Conference on Software Engineering" } },
		authorships: [
			{ author_position: "first", author: { id: "https://openalex.org/A5040818628", display_name: "Daye Nam" } },
			{ author_position: "middle", author: { id: "https://openalex.org/A5050821883", display_name: "Bogdan Vasilescu" } }
		]
	},
	"/authors?filter=openalex_id:A5040818628|A5050821883": {
		meta: { count: 2 },
		results: [
			{ id: "https://openalex.org/A5050821883", display_name: "Bogdan Vasilescu", works_count: 150,
			  cited_by_count: 6131, summary_stats: { h_index: 42, i10_index: 78, "2yr_mean_citedness": 16.4 } },
			{ id: "https://openalex.org/A5040818628", display_name: "Daye Nam", works_count: 34,
			  cited_by_count: 631, summary_stats: { h_index: 9, i10_index: 9, "2yr_mean_citedness": 25.8 } }
		]
	}
};

let nextItemID = 1;
function makeItem(itemTypeID, fields) {
	let tags = [];
	return {
		id: nextItemID++,
		itemTypeID,
		isRegularItem: () => true,
		getField(name) {
			if (!(name in fields)) return "";
			return fields[name];
		},
		setField(name, value) { fields[name] = value; },
		getTags: () => tags.map(t => ({ tag: t })),
		addTag(tag) { if (!tags.includes(tag)) tags.push(tag); },
		removeTag(tag) { tags = tags.filter(t => t !== tag); },
		save: async () => true,
		_tags: () => tags
	};
}

/* -------------------------------------------------------- load plugin ---- */

const sandbox = vm.createContext({
	Zotero, Services: { scriptloader: {} }, console,
	Promise, Math, JSON, String, Number, Object, Array, Set, Map, RegExp, Error,
	setTimeout, encodeURIComponent, encodeURI, Date, isNaN, parseInt, parseFloat,
	PathUtils: { join: (...parts) => parts.join("/") }
});

const rankingsFile = process.env.VENUE_RANKING_DATA_FILE || path.join(ROOT, "data/rankings.js");
for (let file of ["content/normalize.js", "content/matcher.js", "data/rankings.js",
		"content/impact.js", "content/plugin.js"]) {
	let filename = file === "data/rankings.js" ? rankingsFile : path.join(ROOT, file);
	vm.runInContext(fs.readFileSync(filename, "utf8"), sandbox, { filename: file });
}
const VR = sandbox.VenueRanking;
const IMPACT = sandbox.VenueImpact;

/* ------------------------------------------------------------- drive ----- */

check("init", () => {
	VR.init({ id: "venue-ranking@zotero.plugin", version: "1.0.0", rootURI: "file:///plugin/" });
	if (!Zotero.VenueRanking) throw new Error("not exposed on Zotero");
	return "matcher ready";
});

check("addToWindow", () => {
	VR.addToAllWindows();
	if (!doc.documentElement.children.some(c => c.attrs.id === "venue-ranking-style")) {
		throw new Error("stylesheet not injected");
	}
	VR.addToWindow(fakeWindow);   // must be idempotent
	return "style injected once";
});

check("main() registers UI", async () => {
	VR.main();
	if (registered.columns.length !== VR.COLUMNS.filter(col =>
		col.mode === "combined" || VR.isImpactMode(col.mode) || VR.sourceMeta(col.mode)).length) {
		throw new Error("expected a column for each available source and metric");
	}
	if (!registered.sections.length) throw new Error("no item pane section");
	if (!registered.menus.length) throw new Error("no menu");
	if (!registered.panes.length) throw new Error("no preference pane");
	if (!registered.notifiers.length) throw new Error("no notifier");
	return `${registered.columns.length} columns, ${registered.prefObservers.length} pref observers`;
});

const ITEMS = {
	icse: makeItem("conferencePaper", {
		title: "A paper", proceedingsTitle: "Proceedings of the 44th International Conference on Software Engineering"
	}),
	tose: makeItem("journalArticle", {
		title: "A journal paper", publicationTitle: "IEEE Transactions on Software Engineering", ISSN: "0098-5589"
	}),
	unknown: makeItem("conferencePaper", {
		title: "Obscure", proceedingsTitle: "Workshop on Things Nobody Ranked"
	}),
	book: makeItem("book", { title: "A book" }),
	doi: makeItem("conferencePaper", {
		title: "Using an LLM to Help With Code Understanding",
		DOI: "10.1145/3597503.3639187",
		proceedingsTitle: "Proceedings of the 46th International Conference on Software Engineering"
	}),
	unknownDoi: makeItem("journalArticle", {
		title: "Nothing At All", DOI: "10.9999/does-not-exist"
	})
};

check("column data + sorting", () => {
	if (!VR.sourceMeta("norwegian")) return;
	let level = VR.columnData(ITEMS.tose, "norwegian");
	let unknown = VR.columnData(ITEMS.unknown, "norwegian");
	let book = VR.columnData(ITEMS.book, "norwegian");
	if (level !== "0L2") throw new Error("Level 2 must sort first, got " + JSON.stringify(level));
	if (unknown !== "" || book !== "") throw new Error("unmatched items must produce empty cells");
	let combined = VR.columnData(ITEMS.tose, "combined");
	if (!combined) throw new Error("combined column empty for TSE");
	return `Norwegian "${level}", combined "${combined}"`;
});

check("renderCell", () => {
	if (!VR.sourceMeta("norwegian")) return;
	let col = registered.columns.find(c => c.dataKey === "norwegianLevel");
	let treeThis = { getRow: () => ({ ref: ITEMS.tose }) };
	let data = col.dataProvider(ITEMS.tose, col.dataKey);
	let cell = col.renderCell.call(treeThis, 0, data, { className: col.dataKey }, false, doc);
	if (cell.textContent !== "L2") throw new Error("cell text was " + JSON.stringify(cell.textContent));
	if (!cell.children[0].children[0].classes.includes("venue-rank-a")) {
		throw new Error("missing rank chip class");
	}
	if (!cell.attrs.title) throw new Error("missing tooltip");
	let empty = col.renderCell.call(treeThis, 0, "", { className: col.dataKey }, false, doc);
	if (empty.textContent !== "") throw new Error("empty cell should stay empty");
	return `"${cell.textContent}" + tooltip`;
});

check("combined cell labels and styles each source", () => {
	let col = registered.columns.find(c => c.dataKey === "venueRank");
	let data = col.dataProvider(ITEMS.tose, col.dataKey);
	let browserDoc = fakeDocument();
	browserDoc.defaultView = { ZoteroPane: { itemsView: { getRow: () => ({ ref: ITEMS.tose }) } } };
	let renderCell = col.renderCell;
	let cell = renderCell(0, data, { className: col.dataKey }, false, browserDoc);
	let chips = cell.children[0].children;
	if (VR.sourceMeta("core")?.journal.e.length && !chips.some(chip => chip.textContent === "CORE A*")) {
		throw new Error("missing CORE badge");
	}
	if (VR.sourceMeta("sjr") && !chips.some(chip => chip.textContent.startsWith("SJR Q"))) {
		throw new Error("missing SJR badge");
	}
	if (VR.sourceMeta("norwegian") && !chips.some(chip => chip.textContent === "NPI L2")) {
		throw new Error("missing Norwegian level badge");
	}
	if (chips.some(chip => /Accept|–/.test(chip.textContent))) {
		throw new Error("combined cell contains a percentage source or a placeholder");
	}
});

check("Norwegian level resolves an ISSN-only journal", () => {
	if (!VR.sourceMeta("norwegian")) return;
	let item = makeItem("journalArticle", { ISSN: "0028-0836" });
	let result = VR.rank(item)?.results.norwegian;
	if (result?.title !== "Nature" || result?.tier !== "issn") throw new Error("Nature ISSN match missing");
	if (VR.columnData(item, "norwegian") !== "0L2") throw new Error("Level 2 sort key or display changed");
});

check("acceptance rates use the item year and retain a labelled fallback", () => {
	if (!VR.sourceMeta("accept")?.confEdition.includes("OpenAccept")) return;
	let historic = makeItem("conferencePaper", { conferenceName: "EACL", date: "May 2023" });
	let recent = makeItem("conferencePaper", { conferenceName: "EACL", date: "2024" });
	let sameBucket = makeItem("conferencePaper", { conferenceName: "EACL", date: "2021" });
	let missing = makeItem("conferencePaper", { conferenceName: "EACL", date: "1990" });
	let oldData = VR.columnData(historic, "accept");
	if (!oldData.endsWith("24.1% 2023")) throw new Error("wrong historical rate: " + oldData);
	if (!(VR.columnData(recent, "accept") < oldData && oldData < VR.columnData(sameBucket, "accept"))) {
		throw new Error("acceptance rates do not sort numerically");
	}
	let col = registered.columns.find(c => c.dataKey === "acceptRate");
	let cell = col.renderCell.call({ getRow: () => ({ ref: missing }) },
		0, col.dataProvider(missing, col.dataKey), { className: col.dataKey }, false, doc);
	if (cell.textContent !== "20.3% 2024" || !cell.attrs.title.includes("no data for 1990")) {
		throw new Error("fallback must identify the edition and unavailable item year");
	}
	if (!VR.lookupURL(VR.rank(historic).results.accept).includes("2023.eacl-main")) {
		throw new Error("historical rate links to the wrong edition");
	}
});

check("incomplete submission rounds do not hide a historical rate", () => {
	if (!VR.sourceMeta("accept")?.confEdition.includes("csconferences")) return;
	let item = makeItem("conferencePaper", { conferenceName: "SIGMETRICS", date: "2019" });
	let rate = VR.rank(item)?.results.accept?.acceptance;
	if (rate?.year !== 2019 || rate.accepted < 1) throw new Error("recorded rate missing for SIGMETRICS");
});

check("item pane section", () => {
	if (!VR.sourceMeta("norwegian")) return;
	let section = registered.sections[0];
	let body = new FakeElement(doc, "div");
	let summary = null, enabled = null;
	section.onItemChange({ item: ITEMS.icse, setEnabled: v => (enabled = v) });
	if (enabled !== true) throw new Error("section should be enabled for a conference paper");
	section.onRender({ body, item: ITEMS.tose, setSectionSummary: s => (summary = s) });
	if (!summary || !summary.includes("NPI L2")) throw new Error("summary was " + summary);
	if (!body.textContent.includes("IEEE Transactions on Software Engineering")) {
		throw new Error("venue title missing from section body");
	}
	section.onItemChange({ item: ITEMS.book, setEnabled: v => (enabled = v) });
	if (enabled !== false) throw new Error("section should be disabled for a book");
	// Re-render for the same body must not duplicate the stylesheet
	section.onRender({ body, item: ITEMS.tose, setSectionSummary: s => (summary = s) });
	let styles = body.children.filter(c => c.tagName === "style");
	if (styles.length !== 1) throw new Error("stylesheet injected " + styles.length + " times");
	return summary;
});

check("tagging round trip", async () => {
	if (!VR.sourceMeta("norwegian")) return;
	await VR.tagItems([ITEMS.tose, ITEMS.book]);
	let tags = ITEMS.tose._tags();
	if (!tags.includes("Norwegian Register: Level 2")) throw new Error("tags were " + JSON.stringify(tags));
	if (ITEMS.book._tags().length) throw new Error("unmatched item was tagged");
	await VR.tagItems([ITEMS.tose]);
	if (ITEMS.tose._tags().length !== tags.length) throw new Error("re-tagging duplicated tags");
	await VR.untagItems([ITEMS.tose]);
	if (ITEMS.tose._tags().length) throw new Error("tags not removed");
	return JSON.stringify(tags);
});

check("extra field round trip", async () => {
	if (!VR.sourceMeta("norwegian")) return;
	let item = ITEMS.tose;
	item.setField("extra", "Citation Key: foo2020");
	await VR.writeExtra([item]);
	let extra = item.getField("extra");
	if (!/^Citation Key: foo2020$/m.test(extra)) throw new Error("clobbered existing Extra: " + extra);
	if (!/Norwegian Register rank: Level 2/.test(extra)) throw new Error("rank not written: " + extra);
	await VR.writeExtra([item]);              // must replace, not append
	if ((extra = item.getField("extra")).split("Norwegian Register rank").length !== 2) {
		throw new Error("duplicate rank lines: " + extra);
	}
	return JSON.stringify(extra);
});

check("clipboard", () => {
	if (!VR.sourceMeta("norwegian")) return;
	VR.copyRanks([ITEMS.tose, ITEMS.unknown]);
	if (!Zotero._clipboard || !Zotero._clipboard.includes("Norwegian Register Level 2")) {
		throw new Error("clipboard was " + Zotero._clipboard);
	}
	return JSON.stringify(Zotero._clipboard.split("\n")[0]);
});

check("menu commands", () => {
	let submenu = registered.menus[0].menus[0];
	let items = submenu.menus.filter(m => m.menuType === "menuitem");
	if (items.length !== 5) throw new Error("expected 5 menu items");
	for (let m of items) m.onCommand({}, { items: [ITEMS.icse] });
	return items.length + " commands fired";
});

check("notifier invalidates and auto-tags", () => {
	let { observer } = registered.notifiers[0];
	VR.rank(ITEMS.icse);
	observer.notify("modify", "item", [ITEMS.icse.id], {});
	if (VR._cache.has(ITEMS.icse.id)) throw new Error("cache not invalidated");
	observer.notify("add", "item", [ITEMS.icse.id], {});   // autoTag off by default
	return "ok";
});

check("preference changes take effect", () => {
	if (!VR.sourceMeta("norwegian")) return;
	prefs.set("extensions.venue-ranking.source.norwegian", false);
	VR.invalidate();
	if (VR.columnData(ITEMS.tose, "norwegian") !== "") throw new Error("disabled source still reported");
	prefs.set("extensions.venue-ranking.source.norwegian", true);
	VR.invalidate();

	prefs.set("extensions.venue-ranking.strictness", "strict");
	VR.invalidate();
	let strict = VR.columnData(ITEMS.tose, "norwegian");
	prefs.set("extensions.venue-ranking.strictness", "normal");
	VR.invalidate();
	for (let o of registered.prefObservers) o.handler();
	return `strict mode cell: "${strict}"`;
});

check("impact: off by default, no network", async () => {
	let before = Zotero.HTTP.requests.length;
	let record = await IMPACT.lookup(ITEMS.doi);
	if (record !== null) throw new Error("lookup ran while disabled");
	if (Zotero.HTTP.requests.length !== before) throw new Error("a request was sent while disabled");
	if (VR.columnData(ITEMS.doi, "citations") !== "") throw new Error("citations column not empty");
	return "no requests";
});

check("impact: the off-state offers a switch, not directions", () => {
	prefs.set("extensions.venue-ranking.online.enabled", false);
	let section = registered.sections.find(s => s.paneID === "venue-ranking-impact");
	let body = new FakeElement(doc, "div");
	section.onRender({ body, item: ITEMS.doi, setSectionSummary: () => {} });

	let text = body.textContent;
	if (!/openalex\.org/i.test(text)) throw new Error("the off-state hides where data would go");
	let button = findButton(body);
	if (!button) throw new Error("no button to turn lookups on");

	click(button);
	if (!prefs.get("extensions.venue-ranking.online.enabled")) {
		throw new Error("the button did not enable lookups");
	}
	return `"${button.textContent}" flips the pref in place`;
});

check("impact: an empty cell explains itself", () => {
	prefs.set("extensions.venue-ranking.online.enabled", false);
	let off = VR.impactPlaceholder(ITEMS.doi);
	if (!/off/i.test(off)) throw new Error("no hint when lookups are off: " + off);
	prefs.set("extensions.venue-ranking.online.enabled", true);
	IMPACT._cache.clear();
	let notYet = VR.impactPlaceholder(ITEMS.doi);
	if (!/Fetch Citation Metrics/.test(notYet)) throw new Error("no hint when unfetched: " + notYet);
	if (!/No DOI or title/.test(VR.impactPlaceholder(ITEMS.book))) {
		throw new Error("no hint for an item that cannot be looked up");
	}
	return "off / unfetched / unlookupable all explained";
});

check("impact: lookup by DOI", async () => {
	prefs.set("extensions.venue-ranking.online.enabled", true);
	let record = await IMPACT.lookup(ITEMS.doi);
	if (!record || record.status !== "ok") throw new Error("status was " + (record && record.status));
	if (record.work.citations !== 327) throw new Error("citations " + record.work.citations);
	if (!record.work.top1) throw new Error("top-1% flag lost");
	if (record.work.matchedBy !== "DOI") throw new Error("matchedBy " + record.work.matchedBy);
	if (record.authors.length !== 2) throw new Error("authors " + record.authors.length);
	// Author order must follow the paper, not the API's response order
	if (record.authors[0].name !== "Daye Nam") throw new Error("author order lost");
	if (record.authors[0].h !== 9 || record.authors[1].h !== 42) throw new Error("h-index not merged");
	return IMPACT.workSummary(record);
});

check("impact: cached, not refetched", async () => {
	let before = Zotero.HTTP.requests.length;
	let record = await IMPACT.lookup(ITEMS.doi);
	if (Zotero.HTTP.requests.length !== before) throw new Error("refetched a cached item");
	if (!IMPACT.cached(ITEMS.doi)) throw new Error("cached() returned nothing");
	return record.work.citations + " citations from cache";
});

check("impact: columns and tooltip", () => {
	let cites = VR.columnData(ITEMS.doi, "citations");
	let h = VR.columnData(ITEMS.doi, "authorH");
	if (!cites || !h) throw new Error("impact columns empty for a cached item");
	// Larger values must sort first, so their keys must be smaller
	let fewer = VR.descendingKey(10), more = VR.descendingKey(1000);
	if (!(more < fewer)) throw new Error("higher counts do not sort first");
	if (VR.impactCellText(ITEMS.doi, "citations") !== "327") {
		throw new Error("cell text was " + VR.impactCellText(ITEMS.doi, "citations"));
	}
	if (VR.impactCellText(ITEMS.doi, "authorH") !== "42") throw new Error("top h-index wrong");
	if (!VR.impactTooltip(ITEMS.doi).includes("Daye Nam")) throw new Error("tooltip missing authors");
	return `citations "${VR.impactCellText(ITEMS.doi, "citations")}", top h-index 42`;
});

check("impact: unknown DOI is remembered as not-found", async () => {
	let record = await IMPACT.lookup(ITEMS.unknownDoi);
	if (!record || record.status !== "notfound") throw new Error("status " + (record && record.status));
	let before = Zotero.HTTP.requests.length;
	await IMPACT.lookup(ITEMS.unknownDoi);
	if (Zotero.HTTP.requests.length !== before) throw new Error("negative result not cached");
	return "cached as not-found";
});

check("impact: section rendering", async () => {
	let section = registered.sections.find(s => s.paneID === "venue-ranking-impact");
	if (!section) throw new Error("impact section not registered");
	let body = new FakeElement(doc, "div");
	let enabled = null, summary = null;
	section.onItemChange({ item: ITEMS.doi, setEnabled: v => (enabled = v) });
	if (enabled !== true) throw new Error("section disabled for an item with a DOI");
	section.onRender({ body, item: ITEMS.doi, setSectionSummary: s => (summary = s) });
	let text = body.textContent;
	if (!text.includes("327")) throw new Error("citations missing from body");
	if (!text.includes("Bogdan Vasilescu")) throw new Error("authors missing from body");
	if (!text.includes("OpenAlex")) throw new Error("provenance line missing");
	section.onItemChange({ item: ITEMS.book, setEnabled: v => (enabled = v) });
	if (enabled !== false) throw new Error("section enabled for an item with nothing to look up");
	return summary;
});

check("impact: cache survives a save/load cycle", async () => {
	await IMPACT.saveCache();
	let path = IMPACT.cachePath();
	if (!fakeFiles[path]) throw new Error("nothing written to " + path);
	let parsed = JSON.parse(fakeFiles[path]);
	if (!parsed.entries["doi:10.1145/3597503.3639187"]) throw new Error("entry missing from file");
	IMPACT._cache.clear();
	IMPACT._loaded = false;
	await IMPACT.loadCache();
	if (!IMPACT.cached(ITEMS.doi)) throw new Error("cache did not survive reload");
	return Object.keys(parsed.entries).length + " entries persisted";
});

check("impact: bulk fetch", async () => {
	IMPACT._cache.clear();
	await VR.fetchImpact([ITEMS.doi, ITEMS.book]);
	if (!IMPACT.cached(ITEMS.doi)) throw new Error("bulk fetch did not populate the cache");
	return "ok";
});

check("shutdown", () => {
	VR.removeFromAllWindows();
	VR.shutdown();
	if (Zotero.VenueRanking) throw new Error("still attached to Zotero");
	if (doc.documentElement.children.some(c => c.attrs.id === "venue-ranking-style")) {
		throw new Error("stylesheet left behind");
	}
	return "clean";
});

runChecks().then(() => {
	for (let n of notes) console.log(n);
	if (failures.length) {
		console.log("\n" + failures.length + " FAILURE(S):");
		for (let f of failures) console.log("  " + f);
		process.exit(1);
	}
	console.log("\nall plugin smoke tests passed");
});
