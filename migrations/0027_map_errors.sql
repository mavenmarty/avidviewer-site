-- Nov 29, 2026: why the last build of a shared channel map failed on a TV (shown in Admin › Channel maps).
ALTER TABLE channel_maps ADD COLUMN build_error TEXT;
