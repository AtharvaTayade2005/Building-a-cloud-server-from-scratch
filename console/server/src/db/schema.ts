// The database layout. Kept in a .ts file so the compiler carries it into dist/ with the code.
// SCHEMA is version 1 and never changes. Later versions are migrations, so a new database and an upgraded one
// take the same path.
// Times are milliseconds since 1970.
export const SCHEMA_VERSION = 2;

export const SCHEMA = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','user')),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0,1)),
  max_vms INTEGER NOT NULL CHECK (max_vms >= 0),
  max_cores INTEGER NOT NULL CHECK (max_cores >= 0),
  max_memory_mb INTEGER NOT NULL CHECK (max_memory_mb >= 0),
  max_disk_gb INTEGER NOT NULL CHECK (max_disk_gb >= 0),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,  -- an ended session's number is never given to someone else
  token_hash BLOB NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE templates (
  id INTEGER PRIMARY KEY,
  vmid INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
  min_disk_gb INTEGER NOT NULL, boot_disk TEXT NOT NULL,
  approved_by INTEGER REFERENCES users(id), updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE vms (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  vmid INTEGER NOT NULL,
  name TEXT NOT NULL,
  template_id INTEGER NOT NULL REFERENCES templates(id),
  size TEXT NOT NULL,
  cores INTEGER NOT NULL, memory_mb INTEGER NOT NULL, disk_gb INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','creating','running','stopped','deleting',
    'deleted','create_failed','cleanup_failed','delete_failed')),
  error_code TEXT, error_detail TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
) STRICT;
CREATE UNIQUE INDEX vms_vmid_live ON vms(vmid) WHERE state NOT IN ('deleted','create_failed');
CREATE UNIQUE INDEX vms_name_live ON vms(owner_id, name) WHERE state NOT IN ('deleted','create_failed');
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  vm_id INTEGER NOT NULL REFERENCES vms(id),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('create','start','stop','delete')),
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  step TEXT NOT NULL,
  percent REAL,
  submitted_at INTEGER,          -- intent written BEFORE a Proxmox call that starts a task
  upid TEXT, node TEXT,
  baseline_upids TEXT,           -- JSON array, clone only
  secret BLOB,                   -- AES-256-GCM; NULL when status is final
  options TEXT NOT NULL DEFAULT '{}',  -- non-secret JSON: ciUser, sshKeys, stopMode
  failed_step TEXT, error_code TEXT, error_detail TEXT,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  CHECK (status IN ('queued','running') OR secret IS NULL)
) STRICT;
CREATE UNIQUE INDEX jobs_one_active ON jobs(vm_id) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX jobs_upid ON jobs(upid) WHERE upid IS NOT NULL;
CREATE TABLE console_tickets (
  token_hash BLOB PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  vm_id INTEGER NOT NULL REFERENCES vms(id),
  expires_at INTEGER NOT NULL, used_at INTEGER
) STRICT;
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL,
  actor_id INTEGER, actor_name TEXT, action TEXT NOT NULL,
  target_type TEXT, target_id TEXT, target_owner_id INTEGER,
  result TEXT NOT NULL CHECK (result IN ('ok','denied','failed')),
  address TEXT, detail TEXT
) STRICT;
CREATE INDEX audit_owner ON audit_log(target_owner_id, id);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT,'audit_log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT,'audit_log is append-only'); END;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;  -- last_vmid
PRAGMA user_version = 1;
`;

// jobs is rebuilt only to drop the CHECK on kind, so that new kinds of job don't need another rebuild.
const V1_TO_V2 = `
ALTER TABLE users ADD COLUMN max_snapshots INTEGER NOT NULL DEFAULT 4 CHECK (max_snapshots >= 0);
ALTER TABLE users ADD COLUMN max_backups INTEGER NOT NULL DEFAULT 2 CHECK (max_backups >= 0);
ALTER TABLE vms ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1));
ALTER TABLE vms ADD COLUMN start_at_boot INTEGER NOT NULL DEFAULT 0 CHECK (start_at_boot IN (0,1));
ALTER TABLE vms ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE vms ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE vms ADD COLUMN firewall TEXT;              -- JSON {enabled, rules}; NULL = never used
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, vm_id INTEGER NOT NULL REFERENCES vms(id),
  pve_name TEXT NOT NULL, label TEXT NOT NULL, disk_gb INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('working','ready','unknown')), created_at INTEGER NOT NULL,
  UNIQUE (vm_id, pve_name)
) STRICT;
CREATE TABLE backups (
  id INTEGER PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, vm_id INTEGER NOT NULL REFERENCES vms(id),
  storage TEXT NOT NULL, volid TEXT UNIQUE, label TEXT NOT NULL, disk_gb INTEGER NOT NULL,
  disks TEXT NOT NULL, size_bytes INTEGER,             -- disks: JSON names, e.g. ["scsi0","scsi1"]
  state TEXT NOT NULL CHECK (state IN ('working','ready','unknown')), created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE ssh_keys (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL COLLATE NOCASE,
  public_key TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (user_id, name)
) STRICT;
CREATE TABLE jobs_new (
  id INTEGER PRIMARY KEY,
  vm_id INTEGER NOT NULL REFERENCES vms(id),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  step TEXT NOT NULL,
  percent REAL,
  submitted_at INTEGER,          -- intent written BEFORE a Proxmox call that starts a task
  upid TEXT, node TEXT,
  baseline_upids TEXT,           -- JSON array, clone only
  secret BLOB,                   -- AES-256-GCM; NULL when status is final
  options TEXT NOT NULL DEFAULT '{}',  -- non-secret JSON
  failed_step TEXT, error_code TEXT, error_detail TEXT,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  CHECK (status IN ('queued','running') OR secret IS NULL)
) STRICT;
INSERT INTO jobs_new SELECT * FROM jobs;
DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;
CREATE UNIQUE INDEX jobs_one_active ON jobs(vm_id) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX jobs_upid ON jobs(upid) WHERE upid IS NOT NULL;
PRAGMA user_version = 2;
`;

/** MIGRATIONS[n - 1] takes the database from version n to n + 1. */
export const MIGRATIONS: readonly string[] = [V1_TO_V2];
