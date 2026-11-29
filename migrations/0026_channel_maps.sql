-- Nov 29, 2026: one shared channel map for playlists whose catalog is the same as a known one. A TV builds it (the same
-- rules it uses for itself) and uploads it; every TV with a matching playlist downloads it instead of working it out.
-- The admin's fixes (a channel's category) are kept apart from the built map so a rebuild keeps them.
CREATE TABLE channel_maps (
  id          TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  signature   TEXT NOT NULL,              -- JSON array of the catalog's live category names (to recognise others)
  source      TEXT,                       -- the account playlist the signature was taken from
  data        TEXT,                       -- the built map: {"cats":[names], "ch":{channelId: catIndex | [catIndex, shownId]}}
  version     INTEGER NOT NULL DEFAULT 0, -- +1 at every build
  built_at    INTEGER,
  built_by    TEXT,                       -- device id
  overrides   TEXT NOT NULL DEFAULT '{}', -- {"cat":{channelId: category}}
  want_build  INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
ALTER TABLE playlist_catalogs ADD COLUMN map_id TEXT;
