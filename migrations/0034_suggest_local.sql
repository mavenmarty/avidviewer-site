-- Dec 18, 2026 (owner): "Suggest local channels" turned off on one TV showed again on another once the postal code
-- reached it. The choice is kept for the account with the postal code (most recent change wins).
ALTER TABLE users ADD COLUMN suggest_local INTEGER;
ALTER TABLE users ADD COLUMN suggest_at INTEGER;

-- Dec 18, 2026 (owner): Sound timing (Picture & sound) shared by the account's TVs. k is a keyed hash made on the TV
-- with the history key, so this site can't tell which channel a value is for; ms is how much later the sound plays.
CREATE TABLE IF NOT EXISTS sound_timing (
  user_id TEXT NOT NULL,
  k TEXT NOT NULL,
  ms INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, k)
);

-- Dec 18, 2026 (owner: a profile's My List went from many channels to 4 from one TV, with no copy to go back to):
-- the version before each change from a TV is kept, so it can be put back.
ALTER TABLE profile_lists ADD COLUMN prev TEXT;
ALTER TABLE profile_lists ADD COLUMN prev_at INTEGER;
ALTER TABLE profile_lists ADD COLUMN prev_by TEXT;
