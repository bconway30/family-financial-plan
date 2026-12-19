-- Accounts, securities, dated holdings snapshots and cash flows (the upload template's three sheets).
-- Money is stored in whole cents; units and unit values as REAL (prices need sub-cent precision).
-- Allowed values for owner, account type, tax treatment, goal, contributes and cash-flow type are checked by the
-- worker (worker/lists.js), not here, so adding a choice never needs a table rebuild.

CREATE TABLE accounts (
  id            INTEGER PRIMARY KEY,
  label         TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(label) BETWEEN 1 AND 80),
  owner         TEXT NOT NULL CHECK (length(owner) BETWEEN 1 AND 40),
  provider      TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 60),
  account_type  TEXT NOT NULL CHECK (length(account_type) BETWEEN 1 AND 40),
  tax_treatment TEXT NOT NULL CHECK (length(tax_treatment) BETWEEN 1 AND 40),
  goal          TEXT NOT NULL CHECK (length(goal) BETWEEN 1 AND 40),
  contributes   TEXT NOT NULL DEFAULT 'No' CHECK (length(contributes) BETWEEN 1 AND 40),
  notes         TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 200),
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- A fund, stock or cash line. key = 'T:<TICKER>' when it has a ticker, else 'N:<lower-case name>'.
CREATE TABLE securities (
  id           INTEGER PRIMARY KEY,
  key          TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  ticker       TEXT CHECK (ticker IS NULL OR (length(ticker) BETWEEN 1 AND 12 AND ticker = upper(ticker))),
  price_source TEXT NOT NULL DEFAULT 'manual' CHECK (price_source IN ('ticker', 'manual', 'cash')),
  proxy_ticker TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One account's full holdings on one date. Re-uploading the same account and date replaces it.
CREATE TABLE snapshots (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  as_of      TEXT NOT NULL CHECK (as_of GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  source     TEXT NOT NULL CHECK (source IN ('upload', 'sample')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (account_id, as_of)
);

CREATE TABLE holdings (
  id                 INTEGER PRIMARY KEY,
  snapshot_id        INTEGER NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  security_id        INTEGER NOT NULL REFERENCES securities(id),
  units              REAL NOT NULL CHECK (units >= 0),
  unit_value         REAL NOT NULL CHECK (unit_value >= 0),
  market_value_cents INTEGER NOT NULL CHECK (market_value_cents >= 0),
  cost_basis_cents   INTEGER CHECK (cost_basis_cents IS NULL OR cost_basis_cents >= 0),
  vested             INTEGER NOT NULL DEFAULT 1 CHECK (vested IN (0, 1)),
  interest_rate      REAL CHECK (interest_rate IS NULL OR (interest_rate >= 0 AND interest_rate < 1)),
  maturity           TEXT,
  notes              TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 200)
);
CREATE INDEX holdings_snapshot ON holdings(snapshot_id);

-- Money into or out of an account. Amounts are positive; the type gives the direction.
CREATE TABLE cash_flows (
  id           INTEGER PRIMARY KEY,
  account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  date         TEXT NOT NULL CHECK (date GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  type         TEXT NOT NULL CHECK (length(type) BETWEEN 1 AND 60),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  status       TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'estimated')),
  notes        TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 200),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (account_id, date, type, amount_cents)
);
CREATE INDEX cash_flows_account_date ON cash_flows(account_id, date);
