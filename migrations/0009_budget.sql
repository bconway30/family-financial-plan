-- Budget: categories with a kind and a monthly plan, one weekly allowance for flexible spending, transactions, and
-- simple "description contains" rules. Account labels are names you choose (no account numbers).
CREATE TABLE budget_categories (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 40),
  kind          TEXT NOT NULL CHECK (kind IN ('income', 'fixed', 'flexible', 'savings', 'transfer', 'ignore')),
  monthly_cents INTEGER,                    -- plan for income, fixed bills and savings; flexible uses the weekly allowance
  sort          INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE budget_settings (
  key   TEXT PRIMARY KEY CHECK (key IN ('plan')),
  data  TEXT NOT NULL CHECK (length(data) <= 2000)
);
CREATE TABLE transactions (
  id            INTEGER PRIMARY KEY,
  account_label TEXT NOT NULL CHECK (length(account_label) BETWEEN 1 AND 40),
  source        TEXT NOT NULL CHECK (source IN ('csv', 'sync', 'manual')),
  dedupe_key    TEXT NOT NULL UNIQUE,       -- account + bank id, or account + date + amount + description + occurrence
  date          TEXT NOT NULL,
  description   TEXT NOT NULL CHECK (length(description) <= 120),
  amount_cents  INTEGER NOT NULL,           -- negative = money out
  category_id   INTEGER REFERENCES budget_categories(id),
  bank_category TEXT,
  pending       INTEGER NOT NULL DEFAULT 0,
  note          TEXT CHECK (note IS NULL OR length(note) <= 120),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX transactions_date ON transactions(date);
CREATE TABLE budget_rules (
  id          INTEGER PRIMARY KEY,
  pattern     TEXT NOT NULL UNIQUE CHECK (length(pattern) BETWEEN 3 AND 60),
  category_id INTEGER NOT NULL REFERENCES budget_categories(id) ON DELETE CASCADE
);
