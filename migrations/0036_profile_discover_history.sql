-- Dec 19, 2026 (owner: My List went from about 42 titles to 13): every locked copy of a profile's My List and Discover
-- settings that a change replaced is kept (the newest 30 per profile), so one can be put back. Still locked: this site
-- can't read them.
CREATE TABLE IF NOT EXISTS profile_discover_history (
  profile_id  TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  blob        TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  replaced_at INTEGER NOT NULL,
  replaced_by TEXT
);
CREATE INDEX IF NOT EXISTS profile_discover_history_p ON profile_discover_history (profile_id, replaced_at);
