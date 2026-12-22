// Version 1 databases must upgrade without losing anything: losing the database means losing VM ownership.
import { copyFileSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db/open.js';
import { SCHEMA } from '../src/db/schema.js';
import { Stack, waitFor } from './helpers.js';

const TABLES = ['users', 'sessions', 'templates', 'vms', 'jobs', 'console_tickets', 'audit_log', 'settings'];
type Rows = Record<string, Record<string, unknown>[]>;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Writes the rows of a current database into a new file laid out as version 1 was. Returns what it wrote. */
function downgrade(path: string): Rows {
  const from = new BetterSqlite3(path);
  const old = `${path}.old`;
  const to = new BetterSqlite3(old);
  to.pragma('foreign_keys = OFF');
  to.exec(SCHEMA);
  const rows: Rows = {};
  for (const table of TABLES) {
    const columns = (to.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
    rows[table] = from.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all() as Record<string, unknown>[];
    const insert = to.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `@${c}`).join(', ')})`);
    for (const row of rows[table]!) insert.run(row);
  }
  from.close();
  to.close();
  for (const suffix of ['-wal', '-shm']) rmSync(path + suffix, { force: true });
  renameSync(old, path);
  return rows;
}

const schemaOf = (db: BetterSqlite3.Database) => db.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY type, name').all();
const backups = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.bak'));
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'console-migrate-'));
  dirs.push(dir);
  return dir;
};

describe('database upgrade', () => {
  it('MG1 a version 1 file keeps every row, gets the defaults, and its running copy carries on as one copy', async () => {
    const stack = await Stack.start({ sim: { cloneMs: 600 } });
    const admin = await stack.admin();
    const { id } = await admin.create('web');
    await waitFor(() => stack.step(id)?.step === 'clone_wait');
    await stack.app.abort();
    const path = join(stack.dir, 'console.db');
    const before = downgrade(path);
    expect(before['jobs']).toHaveLength(1);
    expect(before['audit_log']!.length).toBeGreaterThan(0);

    const db = openDb(path);
    expect(db.pragma('user_version', { simple: true })).toBe(2);
    for (const table of TABLES) {
      const columns = Object.keys(before[table]![0] ?? {});
      if (columns.length === 0) continue;
      expect([table, db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all()]).toEqual([table, before[table]]);
    }
    expect(db.prepare('SELECT max_snapshots, max_backups FROM users').get()).toEqual({ max_snapshots: 4, max_backups: 2 });
    expect(db.prepare('SELECT paused, start_at_boot, notes, tags, firewall FROM vms').get()).toEqual({
      paused: 0, start_at_boot: 0, notes: '', tags: '[]', firewall: null,
    });
    db.close();
    const [copy] = backups(stack.dir);
    expect(statSync(join(stack.dir, copy!)).mode & 0o777).toBe(0o600);

    await stack.boot();
    await admin.waitState(id, 'running');
    expect(stack.clones()).toHaveLength(1);
    expect(backups(stack.dir)).toHaveLength(1); // none for a database that is already up to date
  });

  it('MG2 an upgrade that fails halfway changes nothing, and the copy opens', () => {
    const dir = folder();
    const path = join(dir, 'console.db');
    const db = new BetterSqlite3(path);
    db.exec(SCHEMA);
    db.prepare("INSERT INTO settings (key, value) VALUES ('last_vmid', '5003')").run();
    db.exec('CREATE TABLE jobs_new (x TEXT) STRICT'); // in the way, late in the upgrade
    const before = schemaOf(db);
    db.close();

    expect(() => openDb(path)).toThrow(/jobs_new/);
    const after = new BetterSqlite3(path);
    expect(after.pragma('user_version', { simple: true })).toBe(1);
    expect(schemaOf(after)).toEqual(before);
    expect(after.prepare('SELECT value FROM settings').all()).toEqual([{ value: '5003' }]);
    after.close();

    const [copy] = backups(dir);
    const restored = join(dir, 'restored.db');
    copyFileSync(join(dir, copy!), restored);
    const opened = new BetterSqlite3(restored);
    expect(opened.prepare('SELECT value FROM settings').all()).toEqual([{ value: '5003' }]);
    opened.close();
  });

  it('MG3 a new database and an upgraded one have the same layout', () => {
    const fresh = openDb(join(folder(), 'console.db'));
    const path = join(folder(), 'console.db');
    const v1 = new BetterSqlite3(path);
    v1.exec(SCHEMA);
    v1.close();
    const upgraded = openDb(path);
    expect(schemaOf(upgraded)).toEqual(schemaOf(fresh));
    expect(backups(join(path, '..'))).toHaveLength(1);
    expect(backups(join(fresh.name, '..'))).toHaveLength(0);
    fresh.close();
    upgraded.close();
  });
});
