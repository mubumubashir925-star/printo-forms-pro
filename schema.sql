-- ═══════════════════════════════════════════════════════════
-- PrintoForms Pro — D1 schema (safe to run more than once)
-- Run:   npm run db:schema
--   or:  wrangler d1 execute printoforms-pro --remote --file=schema.sql
--   or:  paste into Cloudflare Dashboard -> D1 -> printoforms-pro -> Console
-- ═══════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS forms (
  slug              TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  fields_json       TEXT NOT NULL DEFAULT '[]',
  rename_field_id   TEXT NOT NULL DEFAULT '',
  logo_text         TEXT NOT NULL DEFAULT '',
  accent_color      TEXT NOT NULL DEFAULT '#2563eb',
  hide_branding     INTEGER NOT NULL DEFAULT 0,
  public_mode       INTEGER NOT NULL DEFAULT 0,
  manager_password  TEXT NOT NULL DEFAULT '',
  locked            INTEGER NOT NULL DEFAULT 0,
  submission_count  INTEGER NOT NULL DEFAULT 0,   -- stored counter: bulk SQL inserts must update it manually
  last_entry_at     TEXT NOT NULL DEFAULT '',     -- time of the newest entry (set on every submit; the dashboard reads this)
  drive_folder_id   TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  slug         TEXT NOT NULL,
  device_id    TEXT NOT NULL DEFAULT '',
  values_json  TEXT NOT NULL DEFAULT '{}',          -- { "<field id>": "value", ... }
  dup_key      TEXT NOT NULL DEFAULT '',            -- first 4 non-list fields, normalised
  created_at   TEXT NOT NULL
);

-- (idx_sub_slug was removed: idx_sub_slug_id below already covers "all rows of a form")
DROP INDEX IF EXISTS idx_sub_slug;
CREATE INDEX IF NOT EXISTS idx_sub_slug_device  ON submissions(slug, device_id);
CREATE INDEX IF NOT EXISTS idx_sub_slug_dupkey  ON submissions(slug, dup_key);
CREATE INDEX IF NOT EXISTS idx_sub_slug_id      ON submissions(slug, id);

-- Small key/value store (field presets are kept here so they sync across devices)
CREATE TABLE IF NOT EXISTS app_kv (
  k           TEXT PRIMARY KEY,
  v           TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Admin login (the Worker also creates these automatically on first use)
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash  TEXT PRIMARY KEY,                    -- SHA-256 of the session token the browser holds
  expires_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_guard (           -- 3 wrong logins from one IP -> blocked for 1 minute
  ip            TEXT PRIMARY KEY,
  fails         INTEGER NOT NULL,
  last_at       INTEGER NOT NULL,
  blocked_until INTEGER NOT NULL DEFAULT 0
);
-- Admin username/password (hashed) is stored in app_kv under key 'admin_creds'.
-- Locked out?  DELETE FROM app_kv WHERE k = 'admin_creds';   (login becomes admin + ADMIN_PASSWORD again)
