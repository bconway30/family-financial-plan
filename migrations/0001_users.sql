-- People allowed in besides the admin, and what they may do.
-- The admin is not stored here: the ADMIN_EMAIL worker secret names them, so the app always has exactly one admin.
-- Cloudflare Access decides who can reach the site at all; this table decides what each person can do.
CREATE TABLE users (
  email      TEXT PRIMARY KEY CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 200),
  role       TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
