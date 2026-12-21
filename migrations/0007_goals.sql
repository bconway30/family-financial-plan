-- Phase 6: planning settings (retirement, rental, Social Security, college) as JSON per section, and saved scenarios.
-- Values are entered in the app; the code holds only generic defaults.
CREATE TABLE plan_settings (
  section    TEXT PRIMARY KEY CHECK (section IN ('retirement', 'rental', 'social_security', 'college')),
  data       TEXT NOT NULL CHECK (length(data) <= 4000),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE scenarios (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  data       TEXT NOT NULL CHECK (length(data) <= 2000),
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
