/* Venue Ranking -- Zotero bootstrap entry points. */
"use strict";

var VenueNormalize;
var VenueMatcher;
var VenueRankingData;
var VenueImpact;
var VenueRanking;

function log(msg) {
	Zotero.debug("Venue Ranking: " + msg);
}

function install() {
	log("installed");
}

async function startup({ id, version, rootURI }) {
	log("starting " + version);

	Services.scriptloader.loadSubScript(rootURI + "content/normalize.js");
	Services.scriptloader.loadSubScript(rootURI + "content/matcher.js");
	Services.scriptloader.loadSubScript(rootURI + "data/rankings.js");
	Services.scriptloader.loadSubScript(rootURI + "content/impact.js");
	Services.scriptloader.loadSubScript(rootURI + "content/plugin.js");

	VenueRanking.init({ id, version, rootURI });
	VenueRanking.addToAllWindows();
	await VenueRanking.main();
}

function onMainWindowLoad({ window }) {
	if (VenueRanking) VenueRanking.addToWindow(window);
}

function onMainWindowUnload({ window }) {
	if (VenueRanking) VenueRanking.removeFromWindow(window);
}

function shutdown() {
	log("shutting down");
	if (VenueRanking) {
		VenueRanking.removeFromAllWindows();
		VenueRanking.shutdown();
	}
	VenueRanking = undefined;
	VenueImpact = undefined;
	VenueMatcher = undefined;
	VenueNormalize = undefined;
	VenueRankingData = undefined;
}

function uninstall() {
	log("uninstalled");
}
