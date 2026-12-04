-- Dec 4, 2026: the fixes as they were before a bulk change (the local channels clean-up), so Admin › Channel maps can
-- put them back in one step. Channel names given in a map live in overrides.name ({channelId: name}).
ALTER TABLE channel_maps ADD COLUMN overrides_prev TEXT;
ALTER TABLE channel_maps ADD COLUMN overrides_prev_note TEXT;
