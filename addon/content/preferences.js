/*
 * Venue Ranking preference pane controller.
 *
 * Pane scripts run in a sandbox whose prototype is the preferences window, so
 * globals declared here are not reachable from the inline handlers in the
 * markup. Hanging the controller off `Zotero` makes it addressable from both.
 */
"use strict";

Zotero.VenueRankingPrefs = {
	pane: null,

	init(pane) {
		this.pane = pane;
		for (let box of pane.querySelectorAll("[data-venue-source]")) {
			box.hidden = !this.plugin?.sourceMeta(box.getAttribute("data-venue-source"));
		}
		this.describeData();
		let input = pane.querySelector("#vr-test-input");
		if (input) {
			input.addEventListener("keypress", (ev) => {
				if (ev.key === "Enter") {
					ev.preventDefault();
					this.lookup();
				}
			});
		}
	},

	get plugin() {
		return Zotero.VenueRanking;
	},

	describeData() {
		let node = this.pane && this.pane.querySelector("#vr-data-info");
		let vr = this.plugin;
		if (!node) return;
		if (!vr) {
			node.textContent = "Plugin data is not loaded.";
			return;
		}
		let data = vr.matcher.data;
		let lines = [];
		for (let id of Object.keys(data.sources)) {
			let s = data.sources[id];
			lines.push(`${s.label}: ${s.conf.e.length} conferences (${s.confEdition})`
				+ `, ${s.journal.e.length} journals (${s.journalEdition})`);
		}
		let origin = data.meta.profile === "local" ? "Local data" : "Bundled data";
		lines.push(`${origin}, compiled ${data.meta.built}.`);
		node.textContent = lines.join("\n");
	},

	lookup() {
		let vr = this.plugin;
		let out = this.pane && this.pane.querySelector("#vr-test-result");
		let input = this.pane && this.pane.querySelector("#vr-test-input");
		if (!vr || !out || !input) return;
		out.replaceChildren();

		let venue = input.value.trim();
		if (!venue) return;

		let res = vr.matcher.match({
			kind: /journal|transactions|trans\.|acm comput/i.test(venue) ? "journal" : "conf",
			venues: [venue],
			issns: vr.normalize.extractISSNs(venue),
			sources: vr.enabledSources(),
			strictness: vr.getPref("strictness", "normal"),
			crossKind: !!vr.getPref("crossKind", true)
		});

		let doc = out.ownerDocument;
		let any = false;
		for (let id of vr.enabledSources()) {
			let r = res.results[id];
			let row = doc.createElement("div");
			if (r) {
				any = true;
				row.textContent = `${r.sourceLabel}: ${vr.fullRank(r)}`
					+ ` — ${r.title}${r.acronym ? " (" + r.acronym + ")" : ""}`
					+ ` · ${r.kind === "journal" ? "journal" : "conference"} list`
					+ ` · matched by ${r.tierLabel}${r.ambiguous ? ", ambiguous" : ""}`;
			}
			else {
				row.className = "vr-hit-none";
				row.textContent = `${vr.sourceMeta(id).label}: no match`;
			}
			out.appendChild(row);
		}
		if (!any) {
			let hint = doc.createElement("div");
			hint.className = "vr-hit-none";
			hint.textContent = "Nothing found — a more generous matching setting may help.";
			out.appendChild(hint);
		}
	}
};
