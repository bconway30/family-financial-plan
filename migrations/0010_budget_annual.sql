-- Budget: add the 'annual' kind (lumpy costs such as gifts or home improvements, planned per year and tracked year to date).
-- SQLite can't change a CHECK constraint in place, so the table is rebuilt with the same ids.
PRAGMA defer_foreign_keys = true;
CREATE TABLE budget_categories_new (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 40),
  kind          TEXT NOT NULL CHECK (kind IN ('income', 'fixed', 'flexible', 'annual', 'savings', 'transfer', 'ignore')),
  monthly_cents INTEGER,
  sort          INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1
);
INSERT INTO budget_categories_new (id, name, kind, monthly_cents, sort, active) SELECT id, name, kind, monthly_cents, sort, active FROM budget_categories;
DROP TABLE budget_categories;
ALTER TABLE budget_categories_new RENAME TO budget_categories;
