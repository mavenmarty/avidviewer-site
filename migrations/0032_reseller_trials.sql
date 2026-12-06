-- Dec 6, 2026 (owner): 1-day trial lines from Admin › People › an account › Add a line. The panel's 1-day option uses no
-- credits but allows 10 a day, so each trial is counted here by Mountain day. The panel call's trial parameters are set
-- in Admin › Dashboard › Reseller lines (site_state 'reseller_trial_params'); nothing is sent until they are.
ALTER TABLE reseller_lines ADD COLUMN trial INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS reseller_trials (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT NOT NULL,      -- YYYY-MM-DD, America/Denver
  user_id    TEXT NOT NULL,
  line_id    TEXT,
  ok         INTEGER NOT NULL,   -- 1 made, 0 refused by the panel (still counted: the panel may count it)
  by_email   TEXT,
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reseller_trials_day ON reseller_trials (day);
