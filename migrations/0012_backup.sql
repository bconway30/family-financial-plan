-- Quarterly backup to the owner's Dropbox (app-folder access only). 'dropbox' holds the refresh token encrypted with a key
-- derived from the DROPBOX_APP_SECRET secret, plus the last backup's status; 'dropbox_oauth' holds a one-time sign-in state.
CREATE TABLE backup_state (
  key   TEXT PRIMARY KEY CHECK (key IN ('dropbox', 'dropbox_oauth')),
  data  TEXT NOT NULL CHECK (length(data) <= 8000)
);
