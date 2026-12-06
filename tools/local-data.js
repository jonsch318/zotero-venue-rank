"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { directory, filename, readSources } = require("../addon/content/data-catalog.js");
const { compile } = require("../addon/content/data-compiler.js");

async function loadLocalData(bundled) {
	const xdg = process.env.XDG_DATA_HOME || "";
	const root = path.join(xdg.startsWith("/") ? xdg : path.join(os.homedir(), ".local", "share"), directory);
	const catalog = await fs.readFile(path.join(root, filename), "utf8");
	const files = await readSources(catalog, file => fs.readFile(path.join(root, file), "utf8"), console.warn);
	return compile(files, { bundled, log: console.warn });
}

module.exports = { loadLocalData };
