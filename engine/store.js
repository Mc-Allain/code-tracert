// SQLite store (Node's built-in node:sqlite) for one project: per-file fingerprints
// and parsed facts, plus small metadata values.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class Store {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, size INTEGER, mtime REAL, hash TEXT, facts TEXT, error TEXT);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    `);
    this.q = {
      all: this.db.prepare('SELECT path, size, mtime, hash, error FROM files'),
      facts: this.db.prepare('SELECT path, facts FROM files WHERE facts IS NOT NULL'),
      upsert: this.db.prepare('INSERT INTO files (path, size, mtime, hash, facts, error) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime=excluded.mtime, hash=excluded.hash, facts=excluded.facts, error=excluded.error'),
      touch: this.db.prepare('UPDATE files SET size = ?, mtime = ? WHERE path = ?'),
      del: this.db.prepare('DELETE FROM files WHERE path = ?'),
      getMeta: this.db.prepare('SELECT value FROM meta WHERE key = ?'),
      setMeta: this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    };
  }
  fileRows() { return this.q.all.all(); }
  allFacts() { return this.q.facts.all().map((r) => [r.path, JSON.parse(r.facts)]); }
  upsert(p, size, mtime, hash, facts, error) { this.q.upsert.run(p, size, mtime, hash, facts ? JSON.stringify(facts) : null, error ?? null); }
  touch(p, size, mtime) { this.q.touch.run(size, mtime, p); }
  remove(p) { this.q.del.run(p); }
  meta(key) { const r = this.q.getMeta.get(key); return r ? JSON.parse(r.value) : null; }
  setMeta(key, value) { this.q.setMeta.run(key, JSON.stringify(value)); }
  transaction(fn) {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  close() { this.db.close(); }
}
