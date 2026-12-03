-- Dec 3, 2026 (owner): an admin can give one account more (or fewer) devices than the usual 4. NULL: the usual.
ALTER TABLE users ADD COLUMN device_limit INTEGER;
