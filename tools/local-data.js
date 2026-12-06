"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { dataRoots, filename, readSources } = require("../addon/content/data-catalog.js");
const { compile } = require("../addon/content/data-compiler.js");

async function loadLocalData(bundled) {
	const roots = dataRoots({
		platform: process.platform, home: os.homedir(), xdg: process.env.XDG_DATA_HOME,
		localAppData: process.env.LOCALAPPDATA, join: path.join
	});
	for (const root of roots) {
		let catalog;
		try {
			catalog = await fs.readFile(path.join(root, filename), "utf8");
		}
		catch (error) {
			if (error.code === "ENOENT") continue;
			throw error;
		}
		const files = await readSources(catalog, file => fs.readFile(path.join(root, file), "utf8"), console.warn);
		return compile(files, { bundled, log: console.warn });
	}
	throw new Error("Missing local source catalog: " + path.join(roots[0], filename));
}

module.exports = { loadLocalData };
