"use strict";

var VenueDataCatalog = (() => {
	const directory = "zotero-venue-rank";
	const filename = "data-sources.yaml";
	const sourceTypes = new Map([
		["aliases", "json"], ["norwegian", "csv"], ["openAccept", "json"],
		["coreConferences", "csv"], ["coreJournals", "csv"], ["ccfCatalog", "json"],
		["ccfAcronyms", "json"], ["ccfAcceptance", "json"], ["csconferences", "csv"], ["sjr", "csv"]
	]);

	function parse(catalog) {
		const files = new Map();
		for (const raw of catalog.split(/\r?\n/)) {
			const line = raw.trim();
			if (!line || line.startsWith("#")) continue;
			const entry = /^(\w+):\s+(.+)$/.exec(line);
			const id = entry?.[1];
			if (!sourceTypes.has(id) || files.has(id)) {
				throw new Error("Unrecognized or repeated source in " + filename + ": " + line);
			}
			const value = entry[2].startsWith('"') ? JSON.parse(entry[2]) : entry[2];
			if (typeof value !== "string" || !/^data-sources\/[\w .-]+$/.test(value)
				|| !value.endsWith("." + sourceTypes.get(id))) {
				throw new Error("Expected a relative " + sourceTypes.get(id) + " file under data-sources/ for " + id);
			}
			files.set(id, value);
		}
		return files;
	}

	async function readSources(catalog, read, log) {
		const entries = await Promise.all([...parse(catalog)].map(async ([id, file]) => {
			try {
				return [id, { filename: file.split("/")[1], text: await read(file) }];
			}
			catch (error) {
				log("Could not read " + file + ". " + error.message);
				return null;
			}
		}));
		return Object.fromEntries(entries.filter(Boolean));
	}

	async function load(log) {
		const xdg = Services.env.get("XDG_DATA_HOME");
		const base = xdg.startsWith("/") ? xdg
			: PathUtils.join(Services.dirsvc.get("Home", Components.interfaces.nsIFile).path, ".local", "share");
		const root = PathUtils.join(base, directory);
		const catalogPath = PathUtils.join(root, filename);
		if (!await IOUtils.exists(catalogPath)) return {};
		return readSources(await IOUtils.readUTF8(catalogPath),
			file => IOUtils.readUTF8(PathUtils.join(root, ...file.split("/"))), log);
	}

	return { directory, filename, readSources, load };
})();

if (typeof module !== "undefined" && module.exports) module.exports = VenueDataCatalog;
