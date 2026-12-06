"use strict";

var VenueDataCatalog = (() => {
	const directory = "zotero-venue-rank";
	const filename = "data-sources.yaml";
	const sourceTypes = new Map([
		["aliases", "json"], ["norwegian", "csv"], ["openAccept", "json"],
		["coreConferences", "csv"], ["coreJournals", "csv"], ["ccfCatalog", "json"],
		["ccfAcronyms", "json"], ["ccfAcceptance", "json"], ["csconferences", "csv"], ["sjr", "csv"]
	]);

	function dataRoots({ platform, home, xdg, localAppData, join }) {
		const windows = platform === "win32";
		const absolute = value => windows
			? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value)
			: value.startsWith("/");
		if (absolute(xdg || "")) return [join(xdg, directory)];
		const legacy = join(home, ".local", "share", directory);
		if (windows) {
			const base = absolute(localAppData || "") ? localAppData : join(home, "AppData", "Local");
			return [join(base, directory), legacy];
		}
		if (platform === "darwin") return [join(home, "Library", "Application Support", directory), legacy];
		return [legacy];
	}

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
				const text = (await read(file)).replace(/^\uFEFF/, "");
				return [id, { filename: file.split("/")[1], text }];
			}
			catch (error) {
				log("Could not read " + file + ". " + error.message);
				return null;
			}
		}));
		return Object.fromEntries(entries.filter(Boolean));
	}

	async function load(log) {
		const os = Services.appinfo.OS;
		const roots = dataRoots({
			platform: os === "WINNT" ? "win32" : os === "Darwin" ? "darwin" : "linux",
			home: Services.dirsvc.get("Home", Components.interfaces.nsIFile).path,
			xdg: Services.env.get("XDG_DATA_HOME"),
			localAppData: Services.env.get("LOCALAPPDATA"),
			join: (...parts) => PathUtils.join(...parts)
		});
		for (const root of roots) {
			const catalogPath = PathUtils.join(root, filename);
			if (await IOUtils.exists(catalogPath)) {
				return readSources(await IOUtils.readUTF8(catalogPath),
					file => IOUtils.readUTF8(PathUtils.join(root, ...file.split("/"))), log);
			}
		}
		return {};
	}

	return { dataRoots, filename, readSources, load };
})();

if (typeof module !== "undefined" && module.exports) module.exports = VenueDataCatalog;
