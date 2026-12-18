-- Dec 18, 2026 (owner): "Suggest local channels" turned off on one TV showed again on another once the postal code
-- reached it. The choice is kept for the account with the postal code (most recent change wins).
ALTER TABLE users ADD COLUMN suggest_local INTEGER;
ALTER TABLE users ADD COLUMN suggest_at INTEGER;
