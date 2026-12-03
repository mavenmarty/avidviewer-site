-- Dec 2, 2026: when a device started its last channel update, so an update that never finished shows.
ALTER TABLE device_load_status ADD COLUMN started_at INTEGER;
