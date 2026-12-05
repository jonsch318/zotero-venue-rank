#!/usr/bin/env node
/*
 * Replicates the manifest checks Zotero performs at install time, so a broken
 * manifest fails the build instead of failing in the add-ons window.
 *
 * Sources (Zotero 10 omni.ja):
 *   Extension.sys.mjs    parseManifest() -- id / update_url / strict_max_version
 *                        are manifestError()s, and any manifest error makes
 *                        loadManifestFromWebManifest() throw "Extension is invalid"
 *   XPIInstall.sys.mjs   "*" is illegal in strict_min_version
 *   XPIDatabase.sys.mjs  providesUpdatesSecurely -> update_url must be https
 *                        strictCompatibility is true on release builds, so
 *                        strict_max_version is compared literally
 */
"use strict";

const fs = require("fs");
const path = require("path");

const file = path.join(__dirname, "..", "addon", "manifest.json");
const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
const errors = [];
const warnings = [];

const zotero = (manifest.applications || {}).zotero;

if (manifest.manifest_version !== 2) {
	errors.push("manifest_version must be 2 (Zotero does not accept MV3 plugins)");
}
if (!/^[0-9]{1,9}(\.[0-9]{1,9}){0,3}$/.test(String(manifest.version || ""))) {
	errors.push(`version "${manifest.version}" is not a valid extension version`);
}
if (!zotero) {
	errors.push("applications.zotero is missing");
}
else {
	// ExtensionID: a GUID or an email-like string
	if (!zotero.id) {
		errors.push("applications.zotero.id not provided");
	}
	else if (!/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i.test(zotero.id)
			&& !/^[a-z0-9\-._]*@[a-z0-9\-._]+$/i.test(zotero.id)) {
		errors.push(`applications.zotero.id "${zotero.id}" is not a valid extension ID`);
	}

	if (!zotero.update_url) {
		errors.push("applications.zotero.update_url not provided — Zotero 7+ rejects the "
			+ "plugin outright without it");
	}
	else if (!zotero.update_url.startsWith("https:")) {
		errors.push("applications.zotero.update_url must be https, or the plugin is "
			+ "installed but permanently disabled");
	}

	if (!zotero.strict_max_version) {
		errors.push("applications.zotero.strict_max_version not provided");
	}
	else if (zotero.strict_max_version === "*") {
		errors.push('strict_max_version "*" is not accepted; use a concrete bound such as "10.*"');
	}

	if (String(zotero.strict_min_version || "").split(".").some(p => p === "*")) {
		errors.push("the use of '*' in strict_min_version is invalid");
	}
}

// Compatibility with a given Zotero version, the way XPIDatabase does it.
function versionParts(v) {
	return String(v).split(".").map(p => (p === "*" ? Number.MAX_SAFE_INTEGER : parseInt(p, 10) || 0));
}
function compare(a, b) {
	let pa = versionParts(a), pb = versionParts(b);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		let x = pa[i] === undefined ? 0 : pa[i];
		let y = pb[i] === undefined ? 0 : pb[i];
		if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

const TARGETS = ["7.0", "7.0.32", "8.0", "9.0.6", "10.0", "10.999"];
if (zotero && zotero.strict_min_version && zotero.strict_max_version) {
	let supported = TARGETS.filter(v =>
		compare(v, zotero.strict_min_version) >= 0 && compare(v, zotero.strict_max_version) <= 0);
	if (!supported.includes("10.0")) {
		errors.push("the declared version range does not cover Zotero 10.0");
	}
	warnings.push("compatible with: " + supported.join(", "));
}

for (let w of warnings) console.log("    " + w);
if (errors.length) {
	console.error("manifest.json is not installable:");
	for (let e of errors) console.error("  ✗ " + e);
	process.exit(1);
}
console.log("    manifest.json passes Zotero's install-time checks");
