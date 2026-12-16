-- Dec 16, 2026 (owner): "New categories start hidden" for a profile set up to show only a few categories. When a TV sends
-- a playlist's categories and some are new since the last time, they're added to the hidden lists of the profiles that
-- have this on and see that playlist.
ALTER TABLE profiles ADD COLUMN hide_new INTEGER NOT NULL DEFAULT 0;
