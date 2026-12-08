// Headless analysis engine. No UI: the code-tracert server, the CLI, and later
// mc-dev-hub all use this same API and get plain JSON back.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { scanProject, CONFIG_FILES } from './scan.js';
import { parseScript } from './parse-js.js';
import { parseHtml } from './parse-html.js';
import { buildGraph, trace, between, publicNode } from './graph.js';
import { Store } from './store.js';

export const ENGINE_VERSION = 1; // bump when facts change shape; forces a full re-analysis

const hash = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

// One analysis database per project folder, so every host (server, CLI, later
// mc-dev-hub) reuses the same analysis of the same folder.
export const DATA_DIR = path.resolve(import.meta.dirname, '..', 'data');
export function defaultDbPath(root) {
  const key = path.resolve(root).toLowerCase();
  return path.join(DATA_DIR, 'projects', `${hash(key).slice(0, 16)}.db`);
}

export class Engine {
  constructor({ root, dbPath }) {
    this.root = path.resolve(root);
    this.store = new Store(dbPath);
    this.graph = null;
  }

  configFingerprint() {
    const parts = CONFIG_FILES.map((f) => {
      try { return `${f}:${hash(fs.readFileSync(path.join(this.root, f)))}`; } catch { return ''; }
    });
    return hash(parts.join('|') + `|engine:${ENGINE_VERSION}`);
  }

  // Change-only analysis: re-parses added and changed files, drops deleted ones.
  // A config change (package.json, tsconfig.json, framework config) forces a full run.
  analyse({ full = false, onProgress } = {}) {
    const t0 = Date.now();
    if (!fs.existsSync(this.root)) throw new Error(`Folder not found: ${this.root}`);
    const config = this.configFingerprint();
    const configChanged = this.store.meta('config') !== config;
    const reason = full ? 'requested' : configChanged ? (this.store.meta('config') ? 'config changed' : 'first analysis') : null;
    full = full || configChanged;

    const scanned = scanProject(this.root);
    const known = new Map(this.store.fileRows().map((r) => [r.path, r]));
    const stats = { files: scanned.length, added: 0, changed: 0, removed: 0, unchanged: 0, parsed: 0, errors: 0, full, reason };
    const errors = [];

    this.store.transaction(() => {
      scanned.forEach((f, i) => {
        const row = known.get(f.path);
        known.delete(f.path);
        if (!full && row && row.size === f.size && row.mtime === f.mtime) { stats.unchanged++; return; }
        const buf = fs.readFileSync(path.join(this.root, f.path));
        const h = hash(buf);
        if (!full && row && row.hash === h) { this.store.touch(f.path, f.size, f.mtime); stats.unchanged++; return; }
        row ? stats.changed++ : stats.added++;
        let facts = null, error = null;
        try {
          const text = buf.toString('utf8');
          facts = /\.html?$/i.test(f.path) ? parseHtml(f.path, text) : parseScript(f.path, text);
          stats.parsed++;
        } catch (e) {
          error = String(e?.message ?? e);
          stats.errors++;
          errors.push({ file: f.path, error });
        }
        this.store.upsert(f.path, f.size, f.mtime, h, facts, error);
        onProgress?.({ done: i + 1, total: scanned.length, file: f.path });
      });
      for (const gone of known.keys()) { this.store.remove(gone); stats.removed++; }
      this.store.setMeta('config', config);
    });

    this.graph = null;
    this.loadGraph();
    stats.nodes = this.graph.nodes.size;
    stats.edges = this.graph.edgeCount;
    stats.ms = Date.now() - t0;
    stats.at = new Date().toISOString();
    this.store.setMeta('lastAnalysis', { ...stats, errors });
    return { ...stats, errorList: errors };
  }

  loadGraph() {
    if (this.graph) return this.graph;
    let pkg = null;
    try { pkg = JSON.parse(fs.readFileSync(path.join(this.root, 'package.json'), 'utf8')); } catch { /* not a Node project */ }
    this.graph = buildGraph(new Map(this.store.allFacts()), { pkg });
    return this.graph;
  }

  lastAnalysis() { return this.store.meta('lastAnalysis'); }

  entries() {
    const g = this.loadGraph();
    const list = [...g.nodes.values()].filter((n) => n.entry).map((n) => ({ ...publicNode(n), callees: g.out.get(n.id)?.length ?? 0 }));
    const order = { startup: 0, page: 1, route: 2, event: 3 };
    return list.sort((a, b) => order[a.entry] - order[b.entry] || String(a.file).localeCompare(String(b.file)) || a.line - b.line);
  }

  search(q, limit = 80) {
    const g = this.loadGraph();
    const s = String(q ?? '').toLowerCase().trim();
    if (!s) return [];
    const out = [];
    for (const n of g.nodes.values()) {
      if (`${n.label} ${n.file ?? ''}`.toLowerCase().includes(s)) out.push(publicNode(n));
      if (out.length >= limit) break;
    }
    return out;
  }

  node(id) {
    const g = this.loadGraph();
    const n = g.nodes.get(id);
    return n ? { ...publicNode(n), callees: g.out.get(id)?.length ?? 0, callers: g.inn.get(id)?.length ?? 0 } : null;
  }
  trace(id, direction = 'forward', depth = 40) { return trace(this.loadGraph(), id, direction, depth); }
  between(fromId, toId) { return between(this.loadGraph(), fromId, toId); }

  source(file, start = 1, end = start + 80) {
    const full = path.resolve(this.root, file);
    if (!full.startsWith(this.root + path.sep)) throw new Error('File is outside the project');
    const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
    start = Math.max(1, start);
    end = Math.min(lines.length, Math.max(start, end), start + 400);
    return { file, start, end, total: lines.length, lines: lines.slice(start - 1, end) };
  }

  close() { this.store.close(); }
}
