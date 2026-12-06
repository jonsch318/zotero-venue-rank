/* The public inputs are listed in DATA-SOURCES.md with their reuse terms. */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const sources = Object.values(require("../build-config.js"));

function publicInputs() {
	for (const source of sources) {
		if (source.public && !source.redistribution) {
			throw new Error(`Public source needs verified redistribution permission: ${source.file}`);
		}
	}
	return sources.filter(source => source.public);
}

function checkTrackedData() {
	const paths = fs.readFileSync(0, "utf8").split("\0").filter(Boolean);
	publicInputs();
	const allowed = new Set(sources.filter(source => source.redistribution)
		.map(source => "data-sources/" + source.file));
	const blocked = paths.filter(filename => !allowed.has(filename));
	if (blocked.length) throw new Error("Remove these files from Git before release:\n" + blocked.join("\n"));
}

function checkBuiltData(filename) {
	const { meta, sources: built, localSupport } = require(path.resolve(filename));
	const allowed = publicInputs();
	const files = new Set(allowed.map(source => source.file));
	const ids = new Set(allowed.map(source => source.source).filter(Boolean));
	const acceptance = new Set(allowed.map(source => source.dataset).filter(Boolean));
	if (meta.profile !== "public" || meta.inputs.some(file => !files.has(file))
		|| Object.values(localSupport || {}).some(input => !files.has(input.filename))
		|| Object.keys(built).some(id => !ids.has(id))
		|| built.accept?.histories.some(rows => rows.some(row => !acceptance.has(row.dataset)))) {
		throw new Error("The ranked data in this package does not match the public build configuration.");
	}
}

if (require.main === module) {
	try {
		if (process.argv[2]) checkBuiltData(process.argv[2]);
		else checkTrackedData();
	}
	catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}

module.exports = { publicInputs };
