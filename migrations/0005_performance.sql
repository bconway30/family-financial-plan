-- Performance figures worked out by the nightly job (scripts/nightly.mjs) so the app only reads them.
-- scope: 'all' · 'goal:<goal>' · 'account:<id>'; period: '1M' · '3M' · 'YTD' · '1Y' · 'ALL'; data: JSON.
CREATE TABLE perf_cache (
  scope       TEXT NOT NULL,
  period      TEXT NOT NULL,
  data        TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  PRIMARY KEY (scope, period)
) WITHOUT ROWID;
