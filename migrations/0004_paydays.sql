-- Recurring contributions (paydays, monthly 529 deposits). Each run turns due dates into 'estimated' cash_flows rows,
-- which the owner confirms, edits or dismisses. generated_through stops a dismissed estimate from coming back.
CREATE TABLE payday_schedules (
  id                INTEGER PRIMARY KEY,
  account_id        INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  frequency         TEXT NOT NULL CHECK (length(frequency) BETWEEN 1 AND 30),
  first_date        TEXT NOT NULL CHECK (first_date GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  employee_cents    INTEGER NOT NULL DEFAULT 0 CHECK (employee_cents >= 0),
  employer_cents    INTEGER NOT NULL DEFAULT 0 CHECK (employer_cents >= 0),
  flow_type         TEXT NOT NULL DEFAULT 'Employee payroll' CHECK (length(flow_type) BETWEEN 1 AND 60),
  notes             TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 200),
  active            INTEGER NOT NULL DEFAULT 1,
  generated_through TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX cash_flows_status ON cash_flows(status, date);
