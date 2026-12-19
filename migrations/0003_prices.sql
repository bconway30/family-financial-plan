-- Daily prices, daily account values and the price job's log.

-- Where each security's daily price comes from. feed_symbol is a key into prices:
--   'FXAIX' (Tiingo ticker) · 'TSP:C Fund' · 'NY529:1003045' · 'VA529:2036'. NULL = no feed (uses proxy or stays flat).
ALTER TABLE securities ADD COLUMN feed_symbol TEXT;
ALTER TABLE securities ADD COLUMN feed_note TEXT NOT NULL DEFAULT '';

-- Public closing prices. adj = price adjusted for distributions (Tiingo), else equal to close.
CREATE TABLE prices (
  symbol TEXT NOT NULL,
  date   TEXT NOT NULL CHECK (date GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  close  REAL NOT NULL CHECK (close > 0),
  adj    REAL NOT NULL CHECK (adj > 0),
  source TEXT NOT NULL,
  PRIMARY KEY (symbol, date)
) WITHOUT ROWID;

-- One value per account per weekday. estimated = 1 when the date is after the account's latest upload.
CREATE TABLE daily_values (
  account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  date          TEXT NOT NULL,
  value_cents   INTEGER NOT NULL,
  estimated     INTEGER NOT NULL CHECK (estimated IN (0, 1)),
  snapshot_date TEXT NOT NULL,
  PRIMARY KEY (account_id, date)
);

CREATE TABLE job_runs (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed')),
  summary     TEXT NOT NULL DEFAULT '{}'
);
