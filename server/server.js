// code-tracert server: a thin HTTP layer over the headless engine plus the static UI.
// Binds to 127.0.0.1 only. Prints "READY <url>" once listening, for the desktop shell.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { Engine, DATA_DIR, defaultDbPath } from '../engine/index.js';

const PORT = Number(process.env.PORT || process.argv.find((a) => a.startsWith('--port='))?.slice(7) || 4790);
const PUBLIC = path.join(import.meta.dirname, 'public');
const REGISTRY = path.join(DATA_DIR, 'projects.json');

// ---- project registry (projects are registered, not analysed, until asked) ----
function loadProjects() {
  try { return JSON.parse(fs.readFileSync(REGISTRY, 'utf8')); } catch { return []; }
}
function saveProjects(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(REGISTRY, JSON.stringify(list, null, 2));
}
let projects = loadProjects();
const engines = new Map();
function engineFor(id) {
  const p = projects.find((x) => x.id === id);
  if (!p) throw httpError(404, 'Project not found');
  if (!engines.has(id)) engines.set(id, new Engine({ root: p.root, dbPath: defaultDbPath(p.root) }));
  return engines.get(id);
}
function projectView(p) {
  const last = engines.get(p.id)?.lastAnalysis() ?? (fs.existsSync(defaultDbPath(p.root)) ? engineFor(p.id).lastAnalysis() : null);
  return { ...p, lastAnalysis: last ? { at: last.at, files: last.files, nodes: last.nodes, edges: last.edges, ms: last.ms } : null };
}

// ---- helpers ----
function httpError(status, message) { return Object.assign(new Error(message), { status }); }
function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 1e6) throw httpError(413, 'Body too large'); }
  return raw ? JSON.parse(raw) : {};
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
function serveStatic(res, urlPath) {
  const file = path.join(PUBLIC, urlPath === '/' ? 'index.html' : path.normalize(urlPath).replace(/^([/\\])+/, ''));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: 'Not found' });
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

// Opens the Windows folder picker on this PC and returns the chosen path (or null).
function pickFolder() {
  const ps = `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Choose a project folder'; $f.ShowNewFolderButton = $false; $o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; if ($f.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($f.SelectedPath) }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true, timeout: 10 * 60 * 1000 }, (err, stdout) => resolve(err ? null : stdout.trim() || null));
  });
}

// ---- routes ----
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('GET', '/api/projects', () => projects.map(projectView));
route('POST', '/api/projects', async ({ body }) => {
  const root = path.resolve(String(body.root ?? '').trim());
  if (!body.root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw httpError(400, 'Choose an existing folder');
  if (projects.some((p) => p.root.toLowerCase() === root.toLowerCase())) throw httpError(409, 'That folder is already added');
  const p = { id: crypto.randomUUID().slice(0, 8), name: String(body.name || path.basename(root)).trim(), root, autoAnalyse: false, addedAt: new Date().toISOString() };
  projects.push(p);
  saveProjects(projects);
  const analysis = body.analyse ? engineFor(p.id).analyse() : null;
  return { project: projectView(p), analysis };
});
route('DELETE', '/api/projects/:id', ({ params }) => {
  engines.get(params.id)?.close();
  engines.delete(params.id);
  projects = projects.filter((p) => p.id !== params.id);
  saveProjects(projects);
  return { ok: true };
});
route('POST', '/api/projects/:id/analyse', ({ params, body }) => engineFor(params.id).analyse({ full: !!body.full }));
route('GET', '/api/projects/:id/entries', ({ params }) => engineFor(params.id).entries());
route('GET', '/api/projects/:id/search', ({ params, query }) => engineFor(params.id).search(query.get('q')));
route('GET', '/api/projects/:id/node', ({ params, query }) => engineFor(params.id).node(query.get('id')) ?? (() => { throw httpError(404, 'Node not found'); })());
route('GET', '/api/projects/:id/trace', ({ params, query }) =>
  engineFor(params.id).trace(query.get('id'), query.get('dir') === 'backward' ? 'backward' : 'forward', Number(query.get('depth') || 40)) ?? (() => { throw httpError(404, 'Node not found'); })());
route('GET', '/api/projects/:id/between', ({ params, query }) =>
  engineFor(params.id).between(query.get('from'), query.get('to')) ?? (() => { throw httpError(404, 'Node not found'); })());
route('GET', '/api/projects/:id/source', ({ params, query }) =>
  engineFor(params.id).source(query.get('file'), Number(query.get('start') || 1), Number(query.get('end') || 0) || undefined));
route('POST', '/api/pick-folder', async () => ({ path: await pickFolder() }));
route('GET', '/api/health', () => ({ ok: true }));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
  for (const r of routes) {
    const m = r.method === req.method && url.pathname.match(r.re);
    if (!m) continue;
    try {
      const body = req.method === 'GET' ? {} : await readBody(req);
      return send(res, 200, await r.fn({ params: m.groups ?? {}, query: url.searchParams, body }));
    } catch (e) {
      return send(res, e.status ?? 500, { error: e.message });
    }
  }
  send(res, 404, { error: 'Unknown API route' });
});

server.listen(PORT, '127.0.0.1', () => console.log(`READY http://127.0.0.1:${PORT}`));
