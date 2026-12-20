-- Dec 20, 2026 (owner): Match guide… chosen for All my TVs. k is a keyed hash made on the TV with the history key and
-- blob is locked with it (which playlist, stream and guide channel), so this site can't tell which channel it is.
-- A blob whose guide channel is empty or null puts the provider's match back (kept, so every TV learns of it).
CREATE TABLE IF NOT EXISTS guide_matches (
  user_id TEXT NOT NULL,
  k TEXT NOT NULL,
  blob TEXT NOT NULL,
  at INTEGER NOT NULL,
  by_device TEXT,
  PRIMARY KEY (user_id, k)
);
