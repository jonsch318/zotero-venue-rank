/*
 * Paper- and author-level metrics from OpenAlex (CC0).
 *
 * Unlike the venue rankings, this cannot be bundled: it is per-item data for
 * 250M works, so it is fetched live and cached on disk. Every lookup sends one
 * DOI (or title) to an external service, which is why it is off by default.
 *
 * Authors are never looked up by name -- they come back already resolved as
 * OpenAlex author IDs on the paper record, so there is no disambiguation guess.
 */
"use strict";

var VenueImpact = {
	API: "https://api.openalex.org",
	MAX_AUTHORS: 10,
	// Below this, a title search returns noise rather than the paper.
	MIN_TITLE_LENGTH: 12,
	REQUEST_GAP_MS: 120,
	CACHE_VERSION: 1,
	CACHE_FILE: "venue-ranking-impact.json",

	WORK_FIELDS: [
		"id", "doi", "display_name", "publication_year", "cited_by_count",
		"fwci", "citation_normalized_percentile", "authorships", "primary_location"
	].join(","),
	AUTHOR_FIELDS: ["id", "display_name", "works_count", "cited_by_count", "summary_stats"].join(","),

	plugin: null,
	_cache: new Map(),
	_pending: new Map(),
	_lastRequest: 0,
	_saveGeneration: 0,
	_loaded: false,

	init(plugin) {
		this.plugin = plugin;
		this.loadCache().catch(e => Zotero.logError(e));
	},

	shutdown() {
		this._saveGeneration++;   // cancels any pending debounced save
		this.saveCache().catch(e => Zotero.logError(e));
		this._cache.clear();
		this._pending.clear();
		this._loaded = false;
	},

	/* ------------------------------------------------------------ prefs -- */

	enabled() {
		return !!this.plugin.getPref("online.enabled", false);
	},

	autoLookup() {
		return !!this.plugin.getPref("online.autoLookup", false);
	},

	mailto() {
		return String(this.plugin.getPref("online.mailto", "") || "").trim();
	},

	ttlMS() {
		let days = parseInt(this.plugin.getPref("online.ttlDays", 30), 10);
		return (isNaN(days) || days <= 0 ? 30 : days) * 24 * 60 * 60 * 1000;
	},

	/* ------------------------------------------------------------ cache -- */

	cachePath() {
		return PathUtils.join(Zotero.DataDirectory.dir, this.CACHE_FILE);
	},

	async loadCache() {
		if (this._loaded) return;
		this._loaded = true;
		try {
			let text = await Zotero.File.getContentsAsync(this.cachePath());
			let data = JSON.parse(text);
			if (data && data.version === this.CACHE_VERSION && data.entries) {
				for (let [key, record] of Object.entries(data.entries)) {
					this._cache.set(key, record);
				}
			}
			this.plugin.log("impact cache: " + this._cache.size + " entries");
		}
		catch (e) {
			// No cache yet, or it is unreadable -- start fresh either way.
		}
	},

	async saveCache() {
		if (!this._cache.size) return;
		let entries = {};
		for (let [key, record] of this._cache) entries[key] = record;
		try {
			await Zotero.File.putContentsAsync(this.cachePath(),
				JSON.stringify({ version: this.CACHE_VERSION, entries }));
		}
		catch (e) {
			Zotero.logError(e);
		}
	},

	/** Debounced write-behind, so a bulk fetch saves once rather than per item. */
	scheduleSave() {
		let generation = ++this._saveGeneration;
		Zotero.Promise.delay(5000).then(() => {
			if (generation !== this._saveGeneration) return;
			return this.saveCache();
		}).catch(e => Zotero.logError(e));
	},

	/* ------------------------------------------------------- item keys -- */

	/** Normalised DOI, from the field or from an "DOI: ..." line in Extra. */
	doiFor(item) {
		let doi = this.plugin.field(item, "DOI");
		if (!doi) {
			let m = /^\s*DOI:\s*(\S+)\s*$/mi.exec(this.plugin.field(item, "extra"));
			if (m) doi = m[1];
		}
		doi = String(doi || "").trim()
			.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
			.replace(/^doi:\s*/i, "");
		return /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : "";
	},

	/** Cache key: the DOI when there is one, so two libraries share a lookup. */
	keyFor(item) {
		let doi = this.doiFor(item);
		if (doi) return "doi:" + doi.toLowerCase();
		let raw = this.plugin.field(item, "title");
		if (raw.length < this.MIN_TITLE_LENGTH) return "";
		let title = VenueNormalize.basic(raw);
		if (!title) return "";
		let year = (this.plugin.field(item, "date") || "").match(/\d{4}/);
		return "title:" + title + "|" + (year ? year[0] : "");
	},

	/** Items we could look up at all. */
	isLookupable(item) {
		if (!item || typeof item.isRegularItem !== "function" || !item.isRegularItem()) return false;
		return !!this.keyFor(item);
	},

	/** Cached record for an item, or null. Never hits the network. */
	cached(item) {
		let key = this.keyFor(item);
		if (!key) return null;
		let record = this._cache.get(key);
		if (!record) return null;
		if (Date.now() - record.fetched > this.ttlMS()) return null;
		return record;
	},

	/* ------------------------------------------------------------- http -- */

	async request(path) {
		// OpenAlex asks for a contact address in exchange for the faster pool.
		let mail = this.mailto();
		let url = this.API + path + (path.includes("?") ? "&" : "?")
			+ "mailto=" + encodeURIComponent(mail || "zotero-venue-ranking@example.com");

		// Stay well inside OpenAlex's rate limits even during a bulk fetch.
		let wait = this.REQUEST_GAP_MS - (Date.now() - this._lastRequest);
		if (wait > 0) await Zotero.Promise.delay(wait);
		this._lastRequest = Date.now();

		let xhr = await Zotero.HTTP.request("GET", url, {
			responseType: "json",
			timeout: 20000,
			successCodes: [200, 404]
		});
		return xhr.status === 404 ? null : xhr.response;
	},

	/* ----------------------------------------------------------- lookup -- */

	/**
	 * Fetch (or return cached) metrics for one item.
	 * @returns {Promise<Object|null>} the record, or null when lookups are off
	 */
	async lookup(item, options = {}) {
		if (!this.enabled() && !options.force) return null;
		let key = this.keyFor(item);
		if (!key) return null;

		if (!options.refresh) {
			let record = this.cached(item);
			if (record) return record;
		}
		if (this._pending.has(key)) return this._pending.get(key);

		let promise = this._lookup(item, key)
			.catch((e) => {
				Zotero.logError(e);
				return { fetched: Date.now(), status: "error", message: String(e.message || e) };
			})
			.then((record) => {
				this._cache.set(key, record);
				this._pending.delete(key);
				this.scheduleSave();
				return record;
			});
		this._pending.set(key, promise);
		return promise;
	},

	async _lookup(item, key) {
		let work = null, matchedBy = "";

		let doi = this.doiFor(item);
		if (doi) {
			work = await this.request(`/works/doi:${encodeURI(doi)}?select=${this.WORK_FIELDS}`);
			if (work) matchedBy = "DOI";
		}
		if (!work) {
			work = await this.searchByTitle(item);
			if (work) matchedBy = "title";
		}
		if (!work) return { fetched: Date.now(), status: "notfound" };

		let record = {
			fetched: Date.now(),
			status: "ok",
			work: {
				id: work.id,
				title: work.display_name || "",
				year: work.publication_year || null,
				citations: work.cited_by_count || 0,
				fwci: typeof work.fwci === "number" ? work.fwci : null,
				percentile: work.citation_normalized_percentile
					? work.citation_normalized_percentile.value : null,
				top1: !!(work.citation_normalized_percentile
					&& work.citation_normalized_percentile.is_in_top_1_percent),
				top10: !!(work.citation_normalized_percentile
					&& work.citation_normalized_percentile.is_in_top_10_percent),
				venue: (work.primary_location && work.primary_location.source
					&& work.primary_location.source.display_name) || "",
				matchedBy
			},
			authors: await this.fetchAuthors(work)
		};
		return record;
	},

	async searchByTitle(item) {
		let title = this.plugin.field(item, "title");
		if (!title || title.length < this.MIN_TITLE_LENGTH) return null;

		let year = (this.plugin.field(item, "date") || "").match(/\d{4}/);
		let filters = ["title.search:" + encodeURIComponent(title.replace(/[,:]/g, " "))];
		if (year) filters.push("publication_year:" + year[0]);

		let body = await this.request(`/works?filter=${filters.join(",")}`
			+ `&per-page=3&select=${this.WORK_FIELDS}`);
		if (!body || !body.results || !body.results.length) return null;

		// A title search is a guess, so only accept a near-identical title.
		let want = VenueNormalize.basic(title);
		for (let candidate of body.results) {
			let got = VenueNormalize.basic(candidate.display_name || "");
			if (got && VenueNormalize.similarity(want, got) >= 0.85) return candidate;
		}
		return null;
	},

	/**
	 * Author metrics. The IDs come from the paper itself, so this is the one
	 * place where "which Y. Zhang?" is not a question we have to answer.
	 */
	async fetchAuthors(work) {
		let authorships = (work.authorships || []).slice(0, this.MAX_AUTHORS);
		let ids = [];
		let order = new Map();
		for (let a of authorships) {
			let id = a.author && a.author.id;
			if (!id) continue;
			let short = String(id).replace(/^https?:\/\/openalex\.org\//i, "");
			ids.push(short);
			order.set(short, {
				id: short,
				name: (a.author && a.author.display_name) || "",
				position: a.author_position || ""
			});
		}
		if (!ids.length) return [];

		let body = await this.request(`/authors?filter=openalex_id:${ids.join("|")}`
			+ `&per-page=${ids.length}&select=${this.AUTHOR_FIELDS}`);
		if (!body || !body.results) return [...order.values()];

		for (let a of body.results) {
			let short = String(a.id).replace(/^https?:\/\/openalex\.org\//i, "");
			let entry = order.get(short);
			if (!entry) continue;
			let stats = a.summary_stats || {};
			entry.h = stats.h_index || 0;
			entry.i10 = stats.i10_index || 0;
			entry.recent = typeof stats["2yr_mean_citedness"] === "number"
				? stats["2yr_mean_citedness"] : null;
			entry.works = a.works_count || 0;
			entry.citations = a.cited_by_count || 0;
		}
		return [...order.values()];
	},

	/* ------------------------------------------------------- formatting -- */

	compact(n) {
		if (n === null || n === undefined) return "—";
		if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
		if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
		return String(n);
	},

	/** One-line summary of a paper's citation standing. */
	workSummary(record) {
		if (!record || record.status !== "ok") return "";
		let w = record.work;
		let parts = [this.compact(w.citations) + " citations"];
		if (w.fwci !== null) parts.push("FWCI " + (w.fwci >= 10 ? Math.round(w.fwci) : w.fwci.toFixed(2)));
		if (w.top1) parts.push("top 1% of its field");
		else if (w.top10) parts.push("top 10% of its field");
		else if (w.percentile !== null) parts.push("top " + Math.round((1 - w.percentile) * 100) + "% of its field");
		return parts.join(" · ");
	},

	/** The highest author h-index on the paper, for the column. */
	topAuthorH(record) {
		if (!record || record.status !== "ok" || !record.authors) return null;
		let best = null;
		for (let a of record.authors) {
			if (typeof a.h === "number" && (best === null || a.h > best)) best = a.h;
		}
		return best;
	}
};
