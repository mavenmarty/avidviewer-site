-- Dec 27, 2026 (owner): the profiles an admin chose while linking a device by its code (JSON array of profile ids), put
-- on the device when it links. NULL when none were chosen, and for codes people approve themselves.
ALTER TABLE link_codes ADD COLUMN profiles TEXT;
