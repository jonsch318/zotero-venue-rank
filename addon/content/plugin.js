/*
 * Venue Ranking -- main plugin object.
 * Loaded into the bootstrap scope by bootstrap.js.
 */
"use strict";

var VenueRanking = {
	id: null,
	version: null,
	rootURI: null,
	initialized: false,

	PREF: "extensions.venue-ranking.",
	HTML_NS: "http://www.w3.org/1999/xhtml",

	matcher: null,
	_columnKeys: [],
	_paneID: null,
	_impactPaneID: null,
	_menuID: null,
	_impactItemID: null,
	_notifierID: null,
	_prefObservers: [],
	_sectionRefreshers: new Set(),
	_cache: new Map(),
	_windows: new Set(),

	/* ------------------------------------------------------------ setup -- */

	init({ id, version, rootURI }) {
		if (this.initialized) return;
		this.id = id;
		this.version = version;
		this.rootURI = rootURI;
		this.matcher = VenueMatcher.create(VenueRankingData);
		this.normalize = VenueNormalize;   // exposed for the preference pane
		this.impact = VenueImpact;
		VenueImpact.init(this);
		this.initialized = true;
		Zotero.VenueRanking = this;
		this.log("initialized with "
			+ Object.keys(VenueRankingData.sources).join(", ")
			+ " (built " + VenueRankingData.meta.built + ")");
	},

	log(msg) {
		Zotero.debug("Venue Ranking: " + msg);
	},

	getPref(key, fallback) {
		let value = Zotero.Prefs.get(this.PREF + key, true);
		return value === undefined ? fallback : value;
	},

	setPref(key, value) {
		Zotero.Prefs.set(this.PREF + key, value, true);
	},

	enabledSources() {
		return Object.keys(VenueRankingData.sources)
			.filter(id => this.getPref("source." + id, true));
	},

	sourceMeta(id) {
		return VenueRankingData.sources[id];
	},

	/* ------------------------------------------------- item -> ranking -- */

	// Where the venue name lives, per item type. First field wins ties.
	ITEM_FIELDS: {
		conferencePaper: { kind: "conf", fields: ["proceedingsTitle", "conferenceName", "series"] },
		journalArticle: { kind: "journal", fields: ["publicationTitle", "journalAbbreviation"] },
		magazineArticle: { kind: "journal", fields: ["publicationTitle"] },
		bookSection: { kind: "conf", fields: ["bookTitle", "series", "publicationTitle"] }
	},

	field(item, name) {
		try {
			let v = item.getField(name);
			return typeof v === "string" ? v.trim() : "";
		}
		catch (e) {
			return "";
		}
	},

	/** Build the matcher query for an item, or null if the type has no venue. */
	venueQuery(item) {
		if (!item || !item.isRegularItem || !item.isRegularItem()) return null;
		let type = Zotero.ItemTypes.getName(item.itemTypeID);
		let spec = this.ITEM_FIELDS[type];
		if (!spec) return null;

		let venues = [];
		for (let f of spec.fields) {
			let v = this.field(item, f);
			if (v && !venues.includes(v)) venues.push(v);
		}
		let issns = VenueNormalize.extractISSNs(this.field(item, "ISSN"));
		if (!venues.length && !issns.length) return null;
		return {
			kind: spec.kind,
			venues,
			issns,
			sources: this.enabledSources(),
			strictness: this.getPref("strictness", "normal"),
			crossKind: !!this.getPref("crossKind", true)
		};
	},

	/** @returns {{results: Object, best: Object}|null} */
	rank(item) {
		// Trees can hand us collections and searches, whose IDs live in a
		// different space -- caching those would poison real item lookups.
		if (!item || typeof item.isRegularItem !== "function" || !item.isRegularItem()) {
			return null;
		}
		if (this._cache.has(item.id)) return this._cache.get(item.id);
		let q = this.venueQuery(item);
		let out = q ? this.matcher.match(q) : null;
		if (out && !out.best) out = null;
		if (out && out.results.accept?.history) {
			let publicationYear = Number(Zotero.Date.strToDate(this.field(item, "date")).year) || null;
			let base = out.results.accept;
			let edition = base.history.find(row => row.year === publicationYear) || base.history[0];
			let acceptance = {
				...base, rank: edition.rate, url: edition.url,
				acceptance: edition, publicationYear
			};
			out = {
				results: { ...out.results, accept: acceptance },
				best: out.best === base ? acceptance : out.best
			};
		}
		this._cache.set(item.id, out);
		return out;
	},

	invalidate(itemIDs) {
		if (itemIDs) for (let id of itemIDs) this._cache.delete(id);
		else this._cache.clear();
	},

	/* ------------------------------------------------------ formatting -- */

	// Compact forms for the item tree, where a column is ~70px wide.
	SHORT_RANK: {
		"Level 2": "L2",
		"Level 1": "L1",
		"Level 0": "L0",
		"Level X": "LX",
		"National": "Nat.",
		"Regional": "Reg.",
		"Multiconference": "Multi",
		"Journal Published": "Jrnl",
		"Not primarily CS": "non-CS",
		"Survey/Review": "Survey",
		"Unranked": "Unr.",
		"Australasian A": "Aus. A",
		"Australasian B": "Aus. B",
		"Australasian C": "Aus. C"
	},

	isGraded(rank) {
		return /^(A\*|A|B|C|Q[1-4]|Level [12])$/.test(rank);
	},

	/** True when a result should be displayed at all, given the prefs. */
	shows(result) {
		if (!result) return false;
		if (this.isMetric(result.source)) return true;
		if (this.isGraded(result.rank)) return true;
		return !!this.getPref("showNonRanked", true);
	},

	/** Numbers (acceptance rates) rather than grades (A*, Q1). */
	isMetric(sourceID) {
		let meta = this.sourceMeta(sourceID);
		return !!(meta && meta.metric);
	},

	shortRank(result) {
		if (!result) return "";
		let text = this.SHORT_RANK[result.rank] || result.rank;
		if (result.confidence === "weak" && this.getPref("markApproximate", true)) text += "~";
		return text;
	},

	fullRank(result) {
		if (!result) return "";
		if (result.acceptance) return result.rank + " (" + this.acceptanceContext(result) + ")";
		let text = result.rank;
		if (result.note) text += " (" + result.note + ")";
		return text;
	},

	acceptanceContext(result) {
		let { acceptance, publicationYear } = result;
		let context = acceptance.year + ", " + acceptance.accepted + "/" + acceptance.submitted
			+ " accepted via " + acceptance.dataset;
		if (acceptance.year === publicationYear) return context;
		return context + (publicationYear
			? ". Latest available, no data for " + publicationYear
			: ". Latest available, item year unknown");
	},

	/** CSS class used to colour the cell. */
	rankClass(rank) {
		switch (rank) {
			case "A*": return "venue-rank-astar";
			case "A": case "Q1": case "Level 2": return "venue-rank-a";
			case "B": case "Q2": case "Level 1": return "venue-rank-b";
			case "C": case "Q3": return "venue-rank-c";
			case "Q4": return "venue-rank-other";
			default: return "venue-rank-other";
		}
	},

	/**
	 * Column data starts with a fixed-width sort key. Grades use one digit
	 * (0 = A*) and acceptance rates use four digits in tenths of a percent.
	 */
	columnData(item, mode) {
		if (this.isImpactMode(mode)) return this.impactColumnData(item, mode);
		let res = this.rank(item);
		if (!res) return "";
		let sources = this.enabledSources();
		let parts = [], weight = 9;

		if (mode === "combined") {
			// The combined column compares grades; a percentage is not one.
			sources = sources.filter(id => !this.isMetric(id));
			let any = false;
			for (let id of sources) {
				let r = res.results[id];
				if (this.shows(r)) {
					parts.push(this.shortRank(r));
					if (!this.sourceMeta(id).rankOrder) {
						weight = Math.min(weight, this.matcher.rankWeight(r.rank));
					}
					any = true;
				}
				else if (sources.length > 1) {
					parts.push("–");
				}
			}
			if (!any) return "";
		}
		else {
			let r = res.results[mode];
			if (!this.shows(r)) return "";
			if (mode === "accept") {
				let key = String(Math.round(parseFloat(r.rank) * 10)).padStart(4, "0");
				return key + this.shortRank(r) + (r.acceptance ? " " + r.acceptance.year : "");
			}
			parts.push(this.shortRank(r));
			weight = this.sourceMeta(mode).rankOrder?.[r.rank] ?? this.matcher.rankWeight(r.rank);
		}
		return String(Math.min(weight, 9)) + parts.join(" · ");
	},

	/** Tooltip text for a tree cell. */
	tooltip(item, mode = "combined") {
		let res = this.rank(item);
		if (!res) return "";
		let lines = [];
		let sources = mode === "combined"
			? this.enabledSources().filter(id => !this.isMetric(id))
			: [mode];
		for (let id of sources) {
			let r = res.results[id];
			if (!this.shows(r)) continue;
			lines.push(r.sourceLabel + ": " + this.fullRank(r) + "  —  " + r.title
				+ (r.acronym ? " (" + r.acronym + ")" : "")
				+ (!r.acceptance && r.edition ? " · " + r.edition : "")
				+ "\n    matched by " + r.tierLabel + (r.ambiguous ? ", ambiguous" : ""));
		}
		return lines.join("\n");
	},

	/** Substitute {source} {rank} {acronym} {venue} {kind} in a template. */
	applyTemplate(template, result) {
		return String(template || "")
			.replace(/\{source\}/g, result.sourceLabel)
			.replace(/\{rank\}/g, result.rank)
			.replace(/\{acronym\}/g, result.acronym || "")
			.replace(/\{venue\}/g, result.title)
			.replace(/\{kind\}/g, result.kind === "journal" ? "journal" : "conference")
			.trim();
	},

	/** Link to the ranking's own listing for a result. */
	lookupURL(result) {
		if (result.url) return result.url;
		if (result.source === "core") {
			let base = result.kind === "journal"
				? "https://portal.core.edu.au/jnl-ranks/"
				: "https://portal.core.edu.au/conf-ranks/";
			let term = result.acronym || result.title;
			let by = result.acronym ? "acronym" : "all";
			return base + "?search=" + encodeURIComponent(term) + "&by=" + by
				+ "&source=all&sort=arank&page=1";
		}
		return this.sourceMeta(result.source).url;
	},

	/* --------------------------------------------------------- columns -- */

	COLUMNS: [
		{ key: "venueRank", label: "Venue Rank", mode: "combined", width: "204", staticWidth: true },
		{ key: "acceptRate", label: "Accept. Rate", mode: "accept", width: "90", staticWidth: true },
		{ key: "coreRank", label: "CORE Rank", mode: "core" },
		{ key: "ccfRank", label: "CCF Rank", mode: "ccf" },
		{ key: "sjrRank", label: "SJR Quartile", mode: "sjr" },
		{ key: "norwegianLevel", label: "Norwegian Level", mode: "norwegian", width: "112" },
		// Filled only from the impact cache -- never triggers a network call,
		// so scrolling a large library stays offline and instant.
		{ key: "citations", label: "Citations", mode: "citations", width: "72" },
		{ key: "authorH", label: "Author h-index", mode: "authorH", width: "96" }
	],

	/** Columns backed by the OpenAlex cache rather than the bundled lists. */
	isImpactMode(mode) {
		return mode === "citations" || mode === "authorH";
	},

	/**
	 * Sort key for a numeric column where larger is better. Zotero compares the
	 * strings, so the value is inverted and zero-padded; `renderCell` shows the
	 * real number instead of this.
	 */
	descendingKey(value) {
		if (value === null || value === undefined) return "";
		return String(Math.max(0, 999999999 - Math.round(value))).padStart(9, "0");
	},

	impactColumnData(item, mode) {
		let record = VenueImpact.cached(item);
		if (!record || record.status !== "ok") return "";
		if (mode === "citations") return this.descendingKey(record.work.citations);
		let h = VenueImpact.topAuthorH(record);
		return h === null ? "" : this.descendingKey(h);
	},

	impactCellText(item, mode) {
		let record = VenueImpact.cached(item);
		if (!record || record.status !== "ok") return "";
		if (mode === "citations") return VenueImpact.compact(record.work.citations);
		let h = VenueImpact.topAuthorH(record);
		return h === null ? "" : String(h);
	},

	renderRankCell(doc, span, item, data, mode) {
		let content = this.el(doc, "span", "cell-text vr-cell-content");
		span.appendChild(content);
		if (!data) return;

		let res = item && this.rank(item);
		if (!res) {
			content.textContent = String(data).slice(mode === "accept" ? 4 : 1);
			return;
		}
		if (mode === "accept") {
			let r = res.results.accept;
			content.classList.add("vr-cell-number");
			content.appendChild(this.el(doc, "span", "vr-cell-value", this.shortRank(r)));
			if (r.acceptance) {
				content.appendChild(this.el(doc, "span", "vr-cell-year", " " + r.acceptance.year));
			}
		}
		else {
			let sources = mode === "combined" ? this.enabledSources() : [mode];
			for (let id of sources) {
				let r = res.results[id];
				if (this.isMetric(id) || !this.shows(r)) continue;
				let chip = this.el(doc, "span", "vr-cell-chip " + this.rankClass(r.rank));
				if (mode === "combined") {
					let label = this.sourceMeta(id).shortLabel || r.sourceLabel;
					chip.appendChild(this.el(doc, "span", "vr-cell-source", label + " "));
				}
				chip.appendChild(this.el(doc, "span", "vr-cell-value", this.shortRank(r)));
				content.appendChild(chip);
			}
		}
		let tip = this.tooltip(item, mode);
		if (tip) {
			span.setAttribute("title", tip);
			content.setAttribute("title", tip);
		}
	},

	registerColumns() {
		let mgr = Zotero.ItemTreeManager;
		let register = mgr.registerColumn
			? (opt) => mgr.registerColumn(opt)
			: (opt) => mgr.registerColumns(opt);   // Zotero 7.0
		let self = this;

		for (let col of this.COLUMNS) {
			if (col.mode !== "combined" && !this.isImpactMode(col.mode) && !this.sourceMeta(col.mode)) continue;
			let key = register({
				dataKey: col.key,
				label: col.label,
				pluginID: this.id,
				enabledTreeIDs: ["main"],
				flex: 0,
				width: col.width || "72",
				staticWidth: !!col.staticWidth,
				minWidth: 40,
				columnPickerSubMenu: false,
				zoteroPersist: ["width", "hidden", "sortDirection", "ordinal"],
				dataProvider: (item, _dataKey) => {
					try {
						return self.columnData(item, col.mode);
					}
					catch (e) {
						Zotero.logError(e);
						return "";
					}
				},
				renderCell: function (index, data, column, _isFirstColumn, doc) {
					let span = doc.createElement("span");
					span.className = "cell venue-rank-cell " + (column.className || "");
					// Zotero's plugin API may wrap the callback without preserving
					// the receiver. These columns only render in the main items view.
					let view = this?.getRow ? this : doc.defaultView?.ZoteroPane?.itemsView;
					let item = view?.getRow(index)?.ref;

					if (self.isImpactMode(col.mode)) {
						let value = item ? self.impactCellText(item, col.mode) : "";
						let content = self.el(doc, "span", "cell-text vr-cell-content vr-cell-number");
						content.appendChild(self.el(doc, "span", "vr-cell-value", value));
						span.appendChild(content);
						if (item) {
							let tip = value
								? self.impactTooltip(item)
								: self.impactPlaceholder(item);
							if (tip) {
								span.setAttribute("title", tip);
								content.setAttribute("title", tip);
							}
						}
						return span;
					}

					self.renderRankCell(doc, span, item, data, col.mode);
					return span;
				}
			});
			if (key) this._columnKeys.push(Array.isArray(key) ? key[0] : key);
		}
	},

	unregisterColumns() {
		let mgr = Zotero.ItemTreeManager;
		for (let key of this._columnKeys) {
			try {
				mgr.unregisterColumn ? mgr.unregisterColumn(key) : mgr.unregisterColumns(key);
			}
			catch (e) { Zotero.logError(e); }
		}
		this._columnKeys = [];
	},

	/** Re-evaluate every visible cell, e.g. after a preference change. */
	refreshColumns() {
		for (let win of Zotero.getMainWindows()) {
			try {
				let view = win.ZoteroPane && win.ZoteroPane.itemsView;
				if (!view) continue;
				if (view.invalidateRowCache) view.invalidateRowCache(true);
				if (view.tree && view.tree.invalidate) view.tree.invalidate();
			}
			catch (e) { /* a window without an items view is fine */ }
		}
		for (let refresh of this._sectionRefreshers) {
			try { refresh(); }
			catch (e) { /* section may be gone */ }
		}
	},

	/* ------------------------------------------------------- item pane -- */

	registerItemPaneSection() {
		let self = this;
		this._paneID = Zotero.ItemPaneManager.registerSection({
			paneID: "venue-ranking",
			pluginID: this.id,
			header: {
				l10nID: "venue-ranking-section-header",
				icon: this.rootURI + "content/icons/venue-rank.svg"
			},
			sidenav: {
				l10nID: "venue-ranking-section-sidenav",
				icon: this.rootURI + "content/icons/venue-rank-20.svg"
			},
			// Hidden sections are skipped when the pane renders, so visibility
			// has to be decided in onItemChange, which always runs.
			onItemChange: ({ item, setEnabled }) => {
				setEnabled(!!self.venueQuery(item));
			},
			onInit: ({ refresh }) => {
				if (refresh) self._sectionRefreshers.add(refresh);
			},
			onDestroy: () => {
				self._sectionRefreshers.clear();
			},
			onRender: ({ body, item, setSectionSummary }) => {
				try {
					self.renderSection(body, item, setSectionSummary);
				}
				catch (e) {
					Zotero.logError(e);
				}
			}
		});
	},

	registerImpactSection() {
		let self = this;
		this._impactPaneID = Zotero.ItemPaneManager.registerSection({
			paneID: "venue-ranking-impact",
			pluginID: this.id,
			header: {
				l10nID: "venue-ranking-impact-header",
				icon: this.rootURI + "content/icons/venue-rank.svg"
			},
			sidenav: {
				l10nID: "venue-ranking-impact-sidenav",
				icon: this.rootURI + "content/icons/venue-rank-20.svg"
			},
			onItemChange: ({ item, setEnabled }) => {
				setEnabled(VenueImpact.isLookupable(item));
			},
			onRender: ({ body, item, setSectionSummary }) => {
				try {
					self.renderImpact(body, item, setSectionSummary);
				}
				catch (e) {
					Zotero.logError(e);
					// An empty box is indistinguishable from "still loading",
					// so say what went wrong where the user is looking.
					try {
						body.replaceChildren();
						body.appendChild(self.el(body.ownerDocument, "div", "vr-empty",
							"Venue Ranking error: " + (e && e.message ? e.message : e)));
					}
					catch (ignored) { /* nothing more we can do */ }
				}
			}
		});
	},

	renderImpact(body, item, setSectionSummary) {
		let doc = body.ownerDocument;
		body.replaceChildren();
		this.injectSectionStyle(doc, body);
		let container = this.el(doc, "div", "vr-body");
		body.appendChild(container);
		if (setSectionSummary) setSectionSummary("");

		if (!VenueImpact.enabled()) {
			container.appendChild(this.el(doc, "div", "vr-empty",
				"Citation counts and author h-indices are fetched from OpenAlex when "
				+ "you ask for them. Each lookup sends this item's DOI — or its title, "
				+ "if it has no DOI — to openalex.org."));
			let enable = this.el(doc, "button", "vr-button", "Enable citation lookups");
			enable.addEventListener("click", () => {
				this.setPref("online.enabled", true);
				this.setPref("online.autoLookup", true);
				this.refreshColumns();       // re-renders every open section
			});
			container.appendChild(enable);
			return;
		}
		if (!VenueImpact.isLookupable(item)) {
			container.appendChild(this.el(doc, "div", "vr-empty",
				"This item has no DOI or title to look up."));
			return;
		}

		let cached = VenueImpact.cached(item);
		if (cached) {
			this.fillImpact(container, cached, setSectionSummary);
			return;
		}

		// Guard against the selection moving on while the request is in flight.
		this._impactItemID = item.id;
		let token = item.id;
		let start = () => {
			container.replaceChildren();
			container.appendChild(this.el(doc, "div", "vr-meta", "Looking up…"));
			VenueImpact.lookup(item).then((record) => {
				if (this._impactItemID !== token) return;
				if (body.isConnected === false) return;
				container.replaceChildren();
				this.fillImpact(container, record, setSectionSummary);
			}).catch((e) => {
				Zotero.logError(e);
				container.replaceChildren();
				container.appendChild(this.el(doc, "div", "vr-empty", "Lookup failed."));
			});
		};

		if (VenueImpact.autoLookup()) {
			start();
		}
		else {
			let button = this.el(doc, "button", "vr-button", "Look up citations");
			button.addEventListener("click", start);
			container.appendChild(button);
		}
	},

	fillImpact(container, record, setSectionSummary) {
		let doc = container.ownerDocument;
		if (!record || record.status === "notfound") {
			container.appendChild(this.el(doc, "div", "vr-empty",
				"Not found in OpenAlex."));
			return;
		}
		if (record.status !== "ok") {
			container.appendChild(this.el(doc, "div", "vr-empty",
				"Lookup failed" + (record.message ? ": " + record.message : ".")));
			return;
		}

		let w = record.work;
		let paper = this.el(doc, "div", "vr-row");
		paper.appendChild(this.el(doc, "span", "vr-source", "Paper"));
		paper.appendChild(this.el(doc, "span", "vr-rank " + (w.top1
			? "venue-rank-astar" : w.top10 ? "venue-rank-a" : "venue-rank-other"),
			VenueImpact.compact(w.citations) + " citations"));
		paper.appendChild(this.el(doc, "span", "vr-meta",
			VenueImpact.workSummary(record).replace(/^[^·]*·\s*/, "")
			+ (w.matchedBy === "title" ? " · matched by title, not DOI" : "")));
		container.appendChild(paper);

		if (record.authors && record.authors.length) {
			let authors = this.el(doc, "div", "vr-row");
			authors.appendChild(this.el(doc, "span", "vr-source", "Authors"));
			let list = this.el(doc, "div", "vr-authors");
			for (let a of record.authors) {
				let line = this.el(doc, "div", "vr-author");
				line.appendChild(this.el(doc, "span", "vr-author-name", a.name));
				let stats = [];
				if (typeof a.h === "number") stats.push("h-index " + a.h);
				if (typeof a.citations === "number") {
					stats.push(VenueImpact.compact(a.citations) + " citations");
				}
				if (typeof a.works === "number") stats.push(a.works + " works");
				line.appendChild(this.el(doc, "span", "vr-author-stats", stats.join(" · ")));
				list.appendChild(line);
			}
			authors.appendChild(list);
			container.appendChild(authors);
		}

		let when = new Date(record.fetched).toISOString().slice(0, 10);
		container.appendChild(this.el(doc, "div", "vr-query",
			"OpenAlex, retrieved " + when + ". Citation counts measure attention, not quality."));

		if (setSectionSummary) {
			setSectionSummary(VenueImpact.compact(w.citations) + " citations");
		}
	},

	/** Why an impact cell is blank -- otherwise the column looks broken. */
	impactPlaceholder(item) {
		if (!VenueImpact.enabled()) {
			return "Citation lookups are off. Turn them on in the Citation Impact "
				+ "section of the item pane, or in Settings → Venue Ranking.";
		}
		if (!VenueImpact.isLookupable(item)) return "No DOI or title to look up.";
		let record = VenueImpact.cached(item);
		if (record && record.status === "notfound") return "Not found in OpenAlex.";
		if (record && record.status === "error") return "Lookup failed.";
		return "Not fetched yet — right-click → Venue Ranking → Fetch Citation Metrics.";
	},

	impactTooltip(item) {
		let record = VenueImpact.cached(item);
		if (!record || record.status !== "ok") return "";
		let lines = [record.work.title, VenueImpact.workSummary(record)];
		for (let a of (record.authors || []).slice(0, 5)) {
			lines.push("    " + a.name + (typeof a.h === "number" ? " — h-index " + a.h : ""));
		}
		return lines.filter(Boolean).join("\n");
	},

	async fetchImpact(items) {
		if (!VenueImpact.enabled()) {
			this.notify("Citation lookups are off — turn them on in Settings → Venue Ranking");
			return;
		}
		let done = 0, missing = 0;
		for (let item of items) {
			if (!VenueImpact.isLookupable(item)) { missing++; continue; }
			let record = await VenueImpact.lookup(item);
			if (record && record.status === "ok") done++;
			else missing++;
		}
		await VenueImpact.saveCache();
		this.refreshColumns();
		this.notify(`Fetched citation metrics for ${done} item(s)`
			+ (missing ? `, ${missing} not found` : ""));
	},

	renderSection(body, item, setSectionSummary) {
		let doc = body.ownerDocument;
		body.replaceChildren();
		this.injectSectionStyle(doc, body);

		let query = this.venueQuery(item);
		if (!query) {
			if (setSectionSummary) setSectionSummary("");
			body.appendChild(this.el(doc, "div", "vr-empty",
				"This item type has no conference or journal venue."));
			return;
		}

		let res = this.rank(item);
		let summary = [];
		let container = this.el(doc, "div", "vr-body");

		for (let id of this.enabledSources()) {
			let r = res && res.results[id];
			let row = this.el(doc, "div", "vr-row");
			let source = this.sourceMeta(id);
			let src = this.el(doc, "span", "vr-source", source.shortLabel || source.label);
			if (source.shortLabel) src.setAttribute("title", source.label);
			row.appendChild(src);

			if (!this.shows(r)) {
				row.appendChild(this.el(doc, "span", "vr-rank vr-rank-none", "—"));
				row.appendChild(this.el(doc, "span", "vr-venue vr-dim", "no match"));
				container.appendChild(row);
				continue;
			}

			let metric = this.isMetric(id);
			let rank = this.el(doc, "span", "vr-rank " + this.rankClass(r.rank),
				metric ? r.rank : this.fullRank(r));
			row.appendChild(rank);

			let link = this.el(doc, "a", "vr-venue",
				r.title + (r.acronym ? "  (" + r.acronym + ")" : ""));
			link.setAttribute("href", "#");
			link.setAttribute("title", "Open in " + r.sourceLabel + " listing");
			link.addEventListener("click", (ev) => {
				ev.preventDefault();
				Zotero.launchURL(this.lookupURL(r));
			});
			row.appendChild(link);

			let meta = [];
			if (r.acceptance) meta.push(this.acceptanceContext(r));
			if (metric && r.note) meta.push("Recent editions: " + r.note);
			else meta.push(r.kind === "journal" ? "journal list" : "conference list");
			if (r.edition) meta.push(r.edition);
			meta.push("matched by " + r.tierLabel);
			if (r.confidence === "weak") meta.push("approximate");
			if (r.ambiguous) meta.push("ambiguous");
			row.appendChild(this.el(doc, "span", "vr-meta", meta.join(" · ")));

			if (r.ambiguous && r.alternatives.length) {
				let alt = r.alternatives
					.map(a => a.rank + " " + a.title + (a.acronym ? " (" + a.acronym + ")" : ""))
					.join("; ");
				row.appendChild(this.el(doc, "span", "vr-meta vr-dim", "also matches: " + alt));
			}

			summary.push((source.shortLabel || source.label) + " " + this.shortRank(r)
				+ (r.acceptance ? " " + r.acceptance.year : ""));
			container.appendChild(row);
		}

		container.appendChild(this.el(doc, "div", "vr-query", query.venues.length
			? "Venue: “" + query.venues[0] + "”" : "ISSN: " + query.issns.join(", ")));
		body.appendChild(container);
		if (setSectionSummary) setSectionSummary(summary.join(" · "));
	},

	el(doc, tag, className, text) {
		let node = doc.createElementNS(this.HTML_NS, tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	},

	injectSectionStyle(doc, body) {
		if (body.querySelector("style[data-venue-ranking]")) return;
		let style = doc.createElementNS(this.HTML_NS, "style");
		style.setAttribute("data-venue-ranking", "1");
		style.textContent = `
			.vr-body { display: flex; flex-direction: column; gap: 8px; padding: 2px 4px 4px; }
			.vr-row { display: grid; grid-template-columns: 42px auto; column-gap: 6px; align-items: baseline; }
			.vr-source { font-weight: 600; opacity: .65; font-size: .9em; }
			.vr-rank { font-weight: 700; }
			.vr-venue { grid-column: 2; word-break: break-word; text-decoration: none; cursor: pointer; }
			.vr-venue:hover { text-decoration: underline; }
			.vr-meta, .vr-query { grid-column: 2; font-size: .85em; opacity: .6; }
			.vr-query { padding-top: 4px; word-break: break-word; }
			.vr-empty { padding: 4px; opacity: .6; }
			.vr-authors { grid-column: 2; display: flex; flex-direction: column; gap: 2px; }
			.vr-author { display: flex; gap: 6px; flex-wrap: wrap; align-items: baseline; }
			.vr-author-name { font-weight: 500; }
			.vr-author-stats { font-size: .85em; opacity: .6; }
			.vr-button { margin: 2px 0; }
			.vr-dim { opacity: .55; font-weight: 400; }
			.venue-rank-astar { color: var(--accent-green, #1f8b4c); }
			.venue-rank-a { color: var(--accent-green, #1f8b4c); }
			.venue-rank-b { color: var(--accent-blue, #2e6bb8); }
			.venue-rank-c { color: var(--fill-secondary, #666); }
			.venue-rank-other, .vr-rank-none { color: var(--fill-secondary, #888); font-weight: 500; }
		`;
		body.appendChild(style);
	},

	/* ----------------------------------------------------------- menus -- */

	registerMenus() {
		if (!Zotero.MenuManager || !Zotero.MenuManager.registerMenu) return;
		let self = this;
		let itemsOf = (ctx) => (ctx && ctx.items ? ctx.items : []).filter(i => i.isRegularItem());

		this._menuID = Zotero.MenuManager.registerMenu({
			menuID: "venue-ranking-item",
			pluginID: this.id,
			target: "main/library/item",
			menus: [{
				menuType: "submenu",
				l10nID: "venue-ranking-menu",
				icon: this.rootURI + "content/icons/venue-rank.svg",
				menus: [
					{
						menuType: "menuitem",
						l10nID: "venue-ranking-menu-tag",
						onCommand: (_ev, ctx) => self.run(() => self.tagItems(itemsOf(ctx)))
					},
					{
						menuType: "menuitem",
						l10nID: "venue-ranking-menu-untag",
						onCommand: (_ev, ctx) => self.run(() => self.untagItems(itemsOf(ctx)))
					},
					{ menuType: "separator" },
					{
						menuType: "menuitem",
						l10nID: "venue-ranking-menu-extra",
						onCommand: (_ev, ctx) => self.run(() => self.writeExtra(itemsOf(ctx)))
					},
					{
						menuType: "menuitem",
						l10nID: "venue-ranking-menu-copy",
						onCommand: (_ev, ctx) => self.run(() => self.copyRanks(itemsOf(ctx)))
					},
					{ menuType: "separator" },
					{
						menuType: "menuitem",
						l10nID: "venue-ranking-menu-impact",
						onCommand: (_ev, ctx) => self.run(() => self.fetchImpact(itemsOf(ctx)))
					}
				]
			}]
		});
	},

	run(fn) {
		Promise.resolve().then(fn).catch(e => Zotero.logError(e));
	},

	/* --------------------------------------------------------- actions -- */

	/** Tags this plugin owns, so they can be replaced or removed cleanly. */
	ownedTags(item) {
		let labels = Object.keys(VenueRankingData.sources)
			.map(id => VenueRankingData.sources[id].label);
		let template = String(this.getPref("tagTemplate", "{source}: {rank}"));
		// Everything up to the first placeholder is the identifying prefix.
		let head = template.split("{rank}")[0];
		return item.getTags()
			.map(t => t.tag)
			.filter(tag => labels.some((label) => {
				let prefix = head.replace(/\{source\}/g, label).trim();
				return prefix ? tag.startsWith(prefix) : false;
			}));
	},

	async tagItems(items) {
		let template = this.getPref("tagTemplate", "{source}: {rank}");
		let changed = 0, unmatched = 0;
		await Zotero.DB.executeTransaction(async () => {
			for (let item of items) {
				let res = this.rank(item);
				if (!res) { unmatched++; continue; }
				let wanted = [];
				for (let id of this.enabledSources()) {
					let r = res.results[id];
					if (this.shows(r)) wanted.push(this.applyTemplate(template, r));
				}
				if (!wanted.length) { unmatched++; continue; }
				for (let old of this.ownedTags(item)) {
					if (!wanted.includes(old)) item.removeTag(old);
				}
				for (let tag of wanted) item.addTag(tag, 1);   // 1 = automatic tag
				await item.save({ skipDateModifiedUpdate: true });
				changed++;
			}
		});
		this.notify(`Tagged ${changed} item(s)`
			+ (unmatched ? `, ${unmatched} without a ranked venue` : ""));
	},

	async untagItems(items) {
		let changed = 0;
		await Zotero.DB.executeTransaction(async () => {
			for (let item of items) {
				let tags = this.ownedTags(item);
				if (!tags.length) continue;
				for (let tag of tags) item.removeTag(tag);
				await item.save({ skipDateModifiedUpdate: true });
				changed++;
			}
		});
		this.notify(`Removed rank tags from ${changed} item(s)`);
	},

	async writeExtra(items) {
		let template = String(this.getPref("extraTemplate", "{source} rank: {rank}"));
		let head = template.split("{rank}")[0];
		let labels = Object.keys(VenueRankingData.sources)
			.map(id => VenueRankingData.sources[id].label);
		let changed = 0;
		await Zotero.DB.executeTransaction(async () => {
			for (let item of items) {
				let res = this.rank(item);
				if (!res) continue;
				let lines = [];
				for (let id of this.enabledSources()) {
					let r = res.results[id];
					if (this.shows(r)) lines.push(this.applyTemplate(template, r));
				}
				if (!lines.length) continue;

				let existing = this.field(item, "extra")
					.split("\n")
					.filter(line => !labels.some((label) => {
						let prefix = head.replace(/\{source\}/g, label).trim();
						return prefix && line.trim().startsWith(prefix);
					}));
				let extra = existing.concat(lines).join("\n").replace(/\n{3,}/g, "\n\n").trim();
				item.setField("extra", extra);
				await item.save({ skipDateModifiedUpdate: true });
				changed++;
			}
		});
		this.notify(`Updated Extra field of ${changed} item(s)`);
	},

	copyRanks(items) {
		let lines = [];
		for (let item of items) {
			let res = this.rank(item);
			let ranks = [];
			for (let id of this.enabledSources()) {
				let r = res && res.results[id];
				if (this.shows(r)) ranks.push(r.sourceLabel + " " + this.fullRank(r));
			}
			lines.push(this.field(item, "title") + "\t" + (ranks.join(" / ") || "—"));
		}
		let text = lines.join("\n");
		Zotero.Utilities.Internal.copyTextToClipboard(text);
		this.notify(`Copied ${lines.length} row(s) to the clipboard`);
	},

	notify(message) {
		try {
			let win = Zotero.getMainWindow();
			if (!win) return;
			let pw = new Zotero.ProgressWindow({ window: win });
			pw.changeHeadline("Venue Ranking");
			pw.addDescription(message);
			pw.show();
			pw.startCloseTimer(3000);
		}
		catch (e) {
			this.log(message);
		}
	},

	/* -------------------------------------------------------- notifier -- */

	registerNotifier() {
		let self = this;
		this._notifierID = Zotero.Notifier.registerObserver({
			notify(event, type, ids, _extraData) {
				if (type !== "item") return;
				if (event === "modify" || event === "delete" || event === "trash") {
					self.invalidate(ids);
				}
				if (event === "add" && self.getPref("autoTag", false)) {
					self.run(async () => {
						let items = (await Zotero.Items.getAsync(ids))
							.filter(i => i.isRegularItem());
						if (items.length) await self.tagItems(items);
					});
				}
			}
		}, ["item"], "venue-ranking");
	},

	registerPrefObservers() {
		let self = this;
		let keys = Object.keys(VenueRankingData.sources).map(id => "source." + id)
			.concat(["strictness", "markApproximate", "crossKind", "showNonRanked",
				"online.enabled", "online.autoLookup"]);
		for (let key of keys) {
			this._prefObservers.push(Zotero.Prefs.registerObserver(this.PREF + key, () => {
				self.invalidate();
				self.refreshColumns();
			}, true));
		}
	},

	/* ------------------------------------------------------- preferences -- */

	registerPreferencePane() {
		Zotero.PreferencePanes.register({
			pluginID: this.id,
			id: "venue-ranking-prefs",
			label: "Venue Ranking",
			image: this.rootURI + "content/icons/venue-rank-20.svg",
			src: this.rootURI + "content/preferences.xhtml",
			scripts: [this.rootURI + "content/preferences.js"]
		});
	},

	/* ---------------------------------------------------------- windows -- */

	addToWindow(window) {
		this._windows.add(window);
		try {
			window.MozXULElement.insertFTLIfNeeded("venue-ranking.ftl");
		}
		catch (e) {
			Zotero.logError(e);
		}
		// Cell colours live in the main window's document, not the item pane's.
		let doc = window.document;
		if (!doc.getElementById("venue-ranking-style")) {
			let style = doc.createElementNS(this.HTML_NS, "style");
			style.id = "venue-ranking-style";
			style.textContent = `
				.venue-rank-cell .vr-cell-content {
					display: flex; align-items: center; gap: 4px; min-width: 0;
					overflow: hidden; white-space: nowrap;
				}
				.venue-rank-cell .vr-cell-chip {
					display: inline-flex; align-items: baseline; flex: none; gap: 4px;
					padding: 0 4px; line-height: 1.25; border-radius: 4px;
					background-color: color-mix(in srgb, var(--vr-rank-accent, currentColor) 14%, transparent);
				}
				.venue-rank-cell .vr-cell-source { font-size: .85em; }
				.venue-rank-cell .vr-cell-value { font-weight: 600; font-variant-numeric: tabular-nums; }
				.venue-rank-cell .vr-cell-year { font-size: .85em; margin-inline-start: 2px; }
				.venue-rank-cell .vr-cell-number { justify-content: flex-end; width: 100%; }
				:not(.selected) > .venue-rank-cell .venue-rank-astar { --vr-rank-accent: var(--accent-purple, #8456a8); }
				:not(.selected) > .venue-rank-cell .venue-rank-a { --vr-rank-accent: var(--accent-green, #217643); }
				:not(.selected) > .venue-rank-cell .venue-rank-b { --vr-rank-accent: var(--accent-blue, #245ca4); }
			`;
			doc.documentElement.appendChild(style);
		}
	},

	removeFromWindow(window) {
		this._windows.delete(window);
		let style = window.document.getElementById("venue-ranking-style");
		if (style) style.remove();
	},

	addToAllWindows() {
		for (let win of Zotero.getMainWindows()) {
			if (win.ZoteroPane) this.addToWindow(win);
		}
	},

	removeFromAllWindows() {
		for (let win of Zotero.getMainWindows()) {
			if (win.ZoteroPane) this.removeFromWindow(win);
		}
	},

	/* ---------------------------------------------------------- startup -- */

	async main() {
		this.registerColumns();
		this.registerItemPaneSection();
		this.registerImpactSection();
		this.registerMenus();
		this.registerNotifier();
		this.registerPrefObservers();
		this.registerPreferencePane();
	},

	shutdown() {
		this.unregisterColumns();
		if (this._paneID) {
			try { Zotero.ItemPaneManager.unregisterSection(this._paneID); }
			catch (e) { Zotero.logError(e); }
			this._paneID = null;
		}
		if (this._impactPaneID) {
			try { Zotero.ItemPaneManager.unregisterSection(this._impactPaneID); }
			catch (e) { Zotero.logError(e); }
			this._impactPaneID = null;
		}
		if (this._menuID) {
			try { Zotero.MenuManager.unregisterMenu(this._menuID); }
			catch (e) { Zotero.logError(e); }
			this._menuID = null;
		}
		if (this._notifierID) {
			Zotero.Notifier.unregisterObserver(this._notifierID);
			this._notifierID = null;
		}
		for (let id of this._prefObservers) {
			try { Zotero.Prefs.unregisterObserver(id); }
			catch (e) { /* ignore */ }
		}
		this._prefObservers = [];
		this._sectionRefreshers.clear();
		VenueImpact.shutdown();
		this._cache.clear();
		delete Zotero.VenueRanking;
		this.initialized = false;
	}
};
