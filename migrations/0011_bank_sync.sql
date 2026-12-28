-- Bank sync (SimpleFIN Bridge, read-only). sync_state keeps the connection encrypted (AES-GCM; the key lives only in the
-- SIMPLEFIN_KEY GitHub secret) plus the last run's status. sync_accounts maps SimpleFIN's opaque account ids to your labels.
CREATE TABLE sync_state (
  key   TEXT PRIMARY KEY CHECK (key IN ('simplefin')),
  data  TEXT NOT NULL CHECK (length(data) <= 8000)
);
CREATE TABLE sync_accounts (
  sfin_id   TEXT PRIMARY KEY CHECK (length(sfin_id) <= 120),
  label     TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  bank      TEXT CHECK (bank IS NULL OR length(bank) <= 60),
  last_seen TEXT
);
