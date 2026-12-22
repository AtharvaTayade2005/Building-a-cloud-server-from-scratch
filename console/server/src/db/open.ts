import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { MIGRATIONS, SCHEMA, SCHEMA_VERSION } from './schema.js';

export type Database = BetterSqlite3.Database;

export function openDb(path: string): Database {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Create the file first so it is never readable by others, not even for a moment.
  closeSync(openSync(path, 'a', 0o600));
  chmodSync(path, 0o600);
  const db = new BetterSqlite3(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = FULL');
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version > SCHEMA_VERSION) {
    db.close();
    throw new Error('The database was made by a newer version of the console.');
  }
  try {
    if (version === 0) db.transaction(() => db.exec(SCHEMA)).immediate();
    // A database that already holds data is copied first: losing it means the console no longer knows its VMs.
    else if (version < SCHEMA_VERSION) backUp(db, `${path}.v${version}-${Date.now()}.bak`);
    for (let from = Math.max(version, 1); from < SCHEMA_VERSION; from++) {
      db.transaction(() => db.exec(MIGRATIONS[from - 1] as string)).immediate();
    }
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

function backUp(db: Database, to: string): void {
  // Made empty first, so it is never readable by others.
  closeSync(openSync(to, 'wx', 0o600));
  db.prepare('VACUUM INTO ?').run(to);
}
