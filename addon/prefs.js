/* Default preferences. Zotero loads this automatically on plugin startup. */
pref("extensions.venue-ranking.source.core", true);
pref("extensions.venue-ranking.source.ccf", true);
pref("extensions.venue-ranking.source.sjr", true);
pref("extensions.venue-ranking.source.norwegian", true);
pref("extensions.venue-ranking.source.accept", true);

// strict = ISSN / exact title only
// normal = also acronyms and titles contained in a proceedings title
// loose   = also approximate and fuzzy title matches
pref("extensions.venue-ranking.strictness", "normal");

// Append "~" to ranks that came from an approximate match.
pref("extensions.venue-ranking.markApproximate", true);
// Let a conference paper fall back to the journal list and vice versa.
pref("extensions.venue-ranking.crossKind", true);
// Show ranks such as "National" or "Unranked" instead of leaving the cell empty.
pref("extensions.venue-ranking.showNonRanked", true);

// {source} {rank} {acronym} {venue} {kind} are substituted.
pref("extensions.venue-ranking.tagTemplate", "{source}: {rank}");
pref("extensions.venue-ranking.extraTemplate", "{source} rank: {rank}");
// Tag items automatically as they are added to the library.
pref("extensions.venue-ranking.autoTag", false);

// --- Citation impact (OpenAlex) -------------------------------------------
// Off by default: each lookup sends an item's DOI (or title) to openalex.org.
pref("extensions.venue-ranking.online.enabled", false);
// Sent as the "mailto" parameter, which OpenAlex asks for in return for its
// faster request pool. Optional.
pref("extensions.venue-ranking.online.mailto", "");
// Look up automatically when an item is selected. Only takes effect once
// online.enabled is turned on, and only ever for the item being viewed.
pref("extensions.venue-ranking.online.autoLookup", true);
// Days before a cached lookup is considered stale.
pref("extensions.venue-ranking.online.ttlDays", 30);
