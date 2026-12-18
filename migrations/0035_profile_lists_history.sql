-- Dec 18, 2026 (owner: "I would like to know this can't happen again"): every version of a profile's favorites and
-- lists that a change replaced is kept (the newest 30 per profile), so any of them can be put back.
CREATE TABLE IF NOT EXISTS profile_lists_history (
  profile_id  TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  data        TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT,
  replaced_at INTEGER NOT NULL,
  replaced_by TEXT
);
CREATE INDEX IF NOT EXISTS profile_lists_history_p ON profile_lists_history (profile_id, replaced_at);
