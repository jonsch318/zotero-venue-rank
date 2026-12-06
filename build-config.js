"use strict";

// Edit public to choose which inputs the public build compiles.
// redistribution records the verified permission to ship an adapted dataset.
// Keep it null when that permission has not been established.
module.exports = {
	aliases: {
		file: "aliases.json", public: true, redistribution: "Project-curated aliases"
	},
	norwegian: {
		file: "norwegian-register.csv", source: "norwegian",
		public: true, redistribution: "NLOD 2.0"
	},
	openAccept: {
		file: "openaccept.json", source: "accept", dataset: "OpenAccept",
		public: true, redistribution: "CC BY-SA 4.0"
	},
	coreConferences: {
		file: "core-conferences.csv", source: "core",
		public: false, redistribution: null
	},
	coreJournals: {
		file: "core-journals.csv", source: "core",
		public: false, redistribution: null
	},
	ccfCatalog: {
		file: "ccf-catalog.json", source: "ccf",
		public: false, redistribution: null
	},
	ccfAcronyms: {
		file: "ccf-deadlines.json", public: false, redistribution: null
	},
	ccfAcceptance: {
		file: "ccf-accept-rates.json", source: "accept", dataset: "ccf-deadlines",
		public: false, redistribution: null
	},
	csconferences: {
		file: "csconferences.csv", source: "accept", dataset: "csconferences",
		public: false, redistribution: null
	},
	sjr: {
		file: "scimagojr 2025.csv", source: "sjr",
		public: false, redistribution: null
	}
};
