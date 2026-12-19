-- Fund profiles (what each holding is made of) and allocation targets.
-- Percentages are of the fund's total value. Region percentages are of its stock portion.
ALTER TABLE securities ADD COLUMN stocks_pct REAL;
ALTER TABLE securities ADD COLUMN bonds_pct REAL;
ALTER TABLE securities ADD COLUMN cash_pct REAL;
ALTER TABLE securities ADD COLUMN region_us REAL;
ALTER TABLE securities ADD COLUMN region_europe REAL;
ALTER TABLE securities ADD COLUMN region_dev_apac REAL;
ALTER TABLE securities ADD COLUMN region_em_asia REAL;
ALTER TABLE securities ADD COLUMN region_other REAL;
ALTER TABLE securities ADD COLUMN china_pct REAL;           -- of the stock portion; part of emerging Asia
ALTER TABLE securities ADD COLUMN employer_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE securities ADD COLUMN profile_source TEXT NOT NULL DEFAULT '';
ALTER TABLE securities ADD COLUMN profile_as_of TEXT;

-- One row per goal. Stocks share glides in a straight line from start to end; US/international split is of stocks.
CREATE TABLE targets (
  goal          TEXT PRIMARY KEY,
  start_year    INTEGER NOT NULL,
  stocks_start  REAL NOT NULL CHECK (stocks_start BETWEEN 0 AND 100),
  end_year      INTEGER NOT NULL,
  stocks_end    REAL NOT NULL CHECK (stocks_end BETWEEN 0 AND 100),
  us_share      REAL NOT NULL CHECK (us_share BETWEEN 0 AND 100),
  band          REAL NOT NULL DEFAULT 5,                     -- +/- points before a difference is flagged
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO targets (goal, start_year, stocks_start, end_year, stocks_end, us_share) VALUES ('Retirement', 2026, 70, 2051, 45, 65);
