-- 1. Bills paid by autopay were treated as credit card payments (and left out of the budget). Replace the two broad
--    default rules with card-issuer ones, then re-file saved money-out rows that only those broad rules had matched.
DELETE FROM budget_rules WHERE pattern IN ('autopay', 'automatic payment')
  AND category_id IN (SELECT id FROM budget_categories WHERE name = 'Credit card payments');
INSERT OR IGNORE INTO budget_rules (pattern, category_id)
  SELECT p.column1, c.id FROM (VALUES ('payment thank you'), ('payment - thank you'), ('payment-thank you'), ('chase credit crd'), ('chase card'), ('epay chase'),
    ('amex epayment'), ('american express ach'), ('citi card online'), ('citi autopay'), ('capital one crcardpmt'), ('capital one mobile pmt'),
    ('discover e-payment'), ('barclaycard'), ('usaa credit card'), ('credit card payment'), ('credit card pmt')) p
  JOIN budget_categories c ON c.name = 'Credit card payments';
UPDATE transactions SET category_id = (SELECT r.category_id FROM budget_rules r
    WHERE instr(lower(transactions.description), lower(r.pattern)) > 0 ORDER BY length(r.pattern) DESC LIMIT 1)
  WHERE amount_cents < 0 AND category_id IN (SELECT id FROM budget_categories WHERE name = 'Credit card payments')
    AND (instr(lower(description), 'autopay') > 0 OR instr(lower(description), 'automatic payment') > 0);

-- 2. Bank sync remembers how far each account's data is known to be complete, not just when the job last ran.
ALTER TABLE sync_accounts ADD COLUMN good_through TEXT;

-- 5. "Twice a month (15th and last day)" is longer than the old 30-character limit, so it could never be saved.
CREATE TABLE payday_schedules_new (
  id                INTEGER PRIMARY KEY,
  account_id        INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  frequency         TEXT NOT NULL CHECK (length(frequency) BETWEEN 1 AND 60),
  first_date        TEXT NOT NULL CHECK (first_date GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  employee_cents    INTEGER NOT NULL DEFAULT 0 CHECK (employee_cents >= 0),
  employer_cents    INTEGER NOT NULL DEFAULT 0 CHECK (employer_cents >= 0),
  flow_type         TEXT NOT NULL DEFAULT 'Employee payroll' CHECK (length(flow_type) BETWEEN 1 AND 60),
  notes             TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 200),
  active            INTEGER NOT NULL DEFAULT 1,
  generated_through TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO payday_schedules_new (id, account_id, frequency, first_date, employee_cents, employer_cents, flow_type, notes, active, generated_through, created_at)
  SELECT id, account_id, frequency, first_date, employee_cents, employer_cents, flow_type, notes, active, generated_through, created_at FROM payday_schedules;
DROP TABLE payday_schedules;
ALTER TABLE payday_schedules_new RENAME TO payday_schedules;
