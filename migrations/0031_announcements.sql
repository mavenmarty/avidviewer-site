-- Messages to the app (Dec 5, 2026, owner): "New: 8K movies on demand" and other news, drafted at /admin/ › Messages
-- and shown once on each device of the chosen accounts, in the same kind of window as "Service expires soon".
CREATE TABLE IF NOT EXISTS announcements (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  action       TEXT,                          -- app screen the button opens: movies | series | live | sports | discover | search (null: OK only)
  audience     TEXT NOT NULL DEFAULT 'all',   -- all | reseller (accounts with a reseller line on) | chosen (announcement_users)
  min_version  TEXT,                          -- only devices with this app version or newer (null: every version that shows messages)
  days         INTEGER NOT NULL DEFAULT 30,   -- shown for this many days after sending (devices that check in later still get it)
  created_at   INTEGER NOT NULL,
  created_by   TEXT NOT NULL,
  updated_at   INTEGER NOT NULL,
  sent_at      INTEGER,                       -- null: a draft
  sent_by      TEXT,
  ends_at      INTEGER,
  withdrawn_at INTEGER
);

-- The accounts chosen for audience 'chosen'.
CREATE TABLE IF NOT EXISTS announcement_users (
  announcement_id TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  PRIMARY KEY (announcement_id, user_id)
);

-- Each device that has shown a message (so it shows once per device), and whether its button was used.
CREATE TABLE IF NOT EXISTS announcement_seen (
  announcement_id TEXT NOT NULL,
  device_id       TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  seen_at         INTEGER NOT NULL,
  opened          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (announcement_id, device_id)
);
CREATE INDEX IF NOT EXISTS announcement_seen_user ON announcement_seen (user_id);
