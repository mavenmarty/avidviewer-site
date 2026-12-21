-- Dec 21, 2026 (owner: B1G's "XXX | Adults" was hidden for a profile with "New categories start hidden" after it
-- dropped out of one catalog and came back). Every category name a playlist has ever listed, so a category that
-- comes back isn't "new": JSON {"live":[...],"movie":[...],"series":[...]}.
ALTER TABLE playlist_catalogs ADD COLUMN seen TEXT;
