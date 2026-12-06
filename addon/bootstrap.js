/* Venue Ranking -- Zotero bootstrap entry points. */
"use strict";

var VenueNormalize;
var VenueMatcher;
var VenueRankingData;
var VenueDataCatalog;
var VenueDataCompiler;
var VenueImpact;
var VenueRanking;
let startupToken;

function log(msg) {
	Zotero.debug("Venue Ranking: " + msg);
}

function install() {
	log("installed");
}

async function startup({ id, version, rootURI }) {
	log("starting " + version);
	const token = startupToken = {};

	Services.scriptloader.loadSubScript(rootURI + "content/data-catalog.js");
	Services.scriptloader.loadSubScript(rootURI + "content/normalize.js");
	Services.scriptloader.loadSubScript(rootURI + "data/rankings.js");
	try {
		const files = await VenueDataCatalog.load(log);
		if (startupToken !== token) return;
		if (Object.keys(files).length) {
			Services.scriptloader.loadSubScript(rootURI + "content/data-compiler.js");
			VenueRankingData = VenueDataCompiler.compile(files, { bundled: VenueRankingData, log });
		}
	}
	catch (error) {
		log("Could not load local rankings. Using bundled rankings. " + error.message);
	}
	if (startupToken !== token) return;
	Services.scriptloader.loadSubScript(rootURI + "content/matcher.js");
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
	startupToken = undefined;
	if (VenueRanking) {
		VenueRanking.removeFromAllWindows();
		VenueRanking.shutdown();
	}
	VenueRanking = undefined;
	VenueImpact = undefined;
	VenueMatcher = undefined;
	VenueNormalize = undefined;
	VenueRankingData = undefined;
	VenueDataCatalog = undefined;
	VenueDataCompiler = undefined;
}

function uninstall() {
	log("uninstalled");
}
