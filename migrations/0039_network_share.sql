-- Dec 24, 2026 (owner): the network share (SMB) TVs keep the pause and rewind copy on is entered once on the Devices
-- page for every TV. The address, user name and password are locked in the browser like a playlist's login: one copy
-- with the account's vault key (only a passkey opens it) and one for each TV with that TV's own key. The site can't
-- read any of them.
CREATE TABLE IF NOT EXISTS network_share (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  vault      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per TV that has, had or shouldn't get the share. A TV with no row still needs its copy locked.
CREATE TABLE IF NOT EXISTS network_share_devices (
  device_id  TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  action     TEXT NOT NULL,              -- set | test | remove | off (left out by the owner, nothing to do)
  payload    TEXT,                       -- the share locked for this TV; cleared once the TV has it
  sent_at    INTEGER,                    -- when the TV first fetched a copy (so it has something to forget)
  version    INTEGER NOT NULL,           -- grows with every change, so a late answer can't settle a newer one
  status     TEXT NOT NULL,              -- waiting | works | failed | off
  problem    TEXT,                       -- why it doesn't work, in the TV's plain words (never an address or a name)
  free_gb    INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS network_share_devices_user ON network_share_devices (user_id);

-- Set once a TV's app says it can take a share from the account.
ALTER TABLE devices ADD COLUMN takes_share INTEGER NOT NULL DEFAULT 0;
