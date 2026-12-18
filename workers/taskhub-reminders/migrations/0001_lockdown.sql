-- Claude Lockdown (lockdown.js; docs/Guardian/lockdown.md). One row per person,
-- one per enrolled PC. Every lock has a version that only moves forward.
CREATE TABLE IF NOT EXISTS ld_owner (
  owner TEXT PRIMARY KEY,
  all_on INTEGER NOT NULL DEFAULT 0, all_v INTEGER NOT NULL DEFAULT 0, all_at INTEGER, all_by TEXT,
  rem_v INTEGER NOT NULL DEFAULT 0,   -- the "all" lock phone + web were last let out of
  conn_v INTEGER NOT NULL DEFAULT 1   -- bumped to sign every connector out
);
CREATE TABLE IF NOT EXISTS ld_device (
  owner TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
  lk INTEGER NOT NULL DEFAULT 0, lk_v INTEGER NOT NULL DEFAULT 0, lk_at INTEGER, lk_by TEXT,
  un_v INTEGER NOT NULL DEFAULT 0,    -- the "all" lock this PC was last let out of
  off_at INTEGER, off_v INTEGER NOT NULL DEFAULT 0,  -- unlocked offline: when, and up to which lock (shown, never trusted)
  added INTEGER, PRIMARY KEY (owner, id)
);
CREATE TABLE IF NOT EXISTS ld_used (id TEXT PRIMARY KEY, exp INTEGER NOT NULL);
