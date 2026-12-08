// Links per-file facts into one code graph: resolves imports/exports, calls, Express
// routes (with router mounts and middleware chains), events, HTML pages and
// front-end HTTP calls matched to routes by URL. Links that can't be proven are
// marked "possible"; HTTP calls with dynamic URLs are listed as unresolved.
import path from 'node:path';

const EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
// Names too generic to guess a target for when a call can't be resolved exactly.
const GENERIC = new Set(('log error warn info debug push pop shift unshift map filter forEach reduce find findIndex some every includes indexOf ' +
  'join split replace slice splice concat sort reverse keys values entries assign freeze parse stringify toString valueOf then catch finally ' +
  'resolve reject all race get set has add delete clear send json status end write render redirect sendFile next use listen on once emit ' +
  'querySelector querySelectorAll getElementById addEventListener removeEventListener preventDefault stopPropagation appendChild append remove ' +
  'createElement setAttribute getAttribute toggle contains focus click submit fetch setTimeout setInterval clearTimeout clearInterval require ' +
  'useState useEffect useMemo useCallback useRef useContext useReducer setState forceUpdate trim toLowerCase toUpperCase startsWith endsWith ' +
  'match test exec format create update query close open read call apply bind').split(/\s+/));
const EXTERNAL_OBJS = new Set(['console', 'Math', 'JSON', 'Object', 'Array', 'Promise', 'Number', 'String', 'Date', 'process', 'document',
  'window', 'res', 'req', 'response', 'request', 'localStorage', 'sessionStorage', 'navigator', 'location', 'history', 'fs', 'path', 'crypto', 'Reflect']);

export function buildGraph(filesFacts, { pkg } = {}) {
  const nodes = new Map();
  const edges = [];
  const files = new Map();

  for (const [file, f] of filesFacts) {
    const info = { file, f, fns: new Map(), symbols: new Set(f.symbols), imports: new Map(), exports: new Map(), stars: [] };
    for (const fn of f.functions) {
      nodes.set(fn.id, { ...fn, file, label: fn.name === '<module>' ? file : fn.name });
      if (!info.fns.has(fn.name)) info.fns.set(fn.name, fn.id);
    }
    for (const im of f.imports) info.imports.set(im.local, im);
    for (const ex of f.exports) {
      if (ex.star) info.stars.push(ex);
      else if (!info.exports.has(ex.name)) info.exports.set(ex.name, ex);
    }
    files.set(file, info);
  }

  // ---- module and symbol resolution ----
  function resolveModule(fromFile, source) {
    if (!source || !(source.startsWith('.') || source.startsWith('/'))) return null; // package import
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), source));
    const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
    const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => stripped + e), ...EXTS.map((e) => `${base}/index${e}`)];
    return candidates.find((c) => files.has(c)) ?? null;
  }

  // Follows imports/exports to where a name is defined: { file, local } (local '*' = whole module).
  function symbolOf(file, name, depth = 0) {
    const info = files.get(file);
    if (!info || depth > 12) return null;
    if (info.fns.has(name) || info.symbols.has(name)) return { file, local: name };
    const im = info.imports.get(name);
    if (!im) return null;
    const target = resolveModule(file, im.source);
    if (!target) return null;
    if (im.imported === '*') return { file: target, local: '*' };
    return exportOf(target, im.imported, depth + 1);
  }
  function exportOf(file, name, depth = 0) {
    const info = files.get(file);
    if (!info || depth > 12) return null;
    let ex = info.exports.get(name);
    if (!ex && name === 'default') ex = info.exports.get('*');
    if (ex?.newOf) return { file, local: name, newOf: ex.newOf };
    if (ex?.local) return info.fns.has(ex.local) || info.symbols.has(ex.local) ? { file, local: ex.local } : symbolOf(file, ex.local, depth + 1);
    if (ex?.from) {
      const t = resolveModule(file, ex.from);
      return t ? (ex.imported === '*' ? { file: t, local: '*' } : exportOf(t, ex.imported, depth + 1)) : null;
    }
    for (const s of info.stars) {
      const t = resolveModule(file, s.from);
      const r = t && exportOf(t, name, depth + 1);
      if (r) return r;
    }
    return null;
  }
  const fnIn = (file, name) => files.get(file)?.fns.get(name) ?? null;

  function classMember(file, className, prop) {
    const c = symbolOf(file, className);
    return c ? fnIn(c.file, `${c.local}.${prop}`) : null;
  }
  function resolveName(file, name) {
    const s = symbolOf(file, name);
    if (!s) return null;
    if (s.local === '*') { // const fn = require('./fn'); fn()
      const d = exportOf(s.file, 'default');
      return d ? fnIn(d.file, d.local) : null;
    }
    return fnIn(s.file, s.local);
  }
  function resolveMember(file, obj, prop) {
    const direct = fnIn(file, `${obj}.${prop}`);
    if (direct) return direct;
    const info = files.get(file);
    const root = obj.split('.')[0];
    if (obj === root && info?.f.newVars[obj]) return classMember(file, info.f.newVars[obj], prop);
    if (obj !== root) return null;
    const s = symbolOf(file, obj);
    if (!s) return null;
    if (s.local === '*') {
      const e = exportOf(s.file, prop);
      if (e) return fnIn(e.file, e.local);
      const whole = exportOf(s.file, 'default');
      if (whole?.newOf) return classMember(whole.file, whole.newOf, prop);
      return whole ? fnIn(whole.file, `${whole.local}.${prop}`) : null;
    }
    if (s.newOf) return classMember(s.file, s.newOf, prop);
    const tInfo = files.get(s.file);
    if (tInfo?.f.newVars[s.local]) return classMember(s.file, tInfo.f.newVars[s.local], prop);
    return fnIn(s.file, `${s.local}.${prop}`);
  }

  const byShortName = new Map();
  for (const n of nodes.values()) {
    if (n.kind === 'module' || n.kind === 'handler') continue;
    const short = n.name.split('.').pop();
    if (!byShortName.has(short)) byShortName.set(short, []);
    byShortName.get(short).push(n.id);
  }
  function guess(name) {
    if (!name || GENERIC.has(name)) return [];
    return (byShortName.get(name) ?? []).slice(0, 3).map((id) => ({ id, certainty: 'possible' }));
  }

  const externals = new Map();
  function externalNode(text) {
    const id = `external:${text}`;
    if (!nodes.has(id)) nodes.set(id, { id, name: text, label: text, kind: 'external', file: null, line: null });
    externals.set(id, true);
    return id;
  }

  // Resolves a reference to graph node ids. Exact matches are "sure", name guesses "possible".
  function resolveRef(file, r, { allowGuess = true } = {}) {
    if (!r) return [];
    const sure = (id) => (id ? [{ id, certainty: 'sure' }] : null);
    switch (r.t) {
      case 'node': return nodes.has(r.id) ? [{ id: r.id, certainty: 'sure' }] : [];
      case 'id': {
        const s = sure(resolveName(file, r.name));
        if (s) return s;
        const im = files.get(file)?.imports.get(r.name);
        if (im && !resolveModule(file, im.source)) return []; // from a package
        return allowGuess ? guess(r.name) : [];
      }
      case 'member': {
        const s = sure(resolveMember(file, r.obj, r.prop));
        if (s) return s;
        const root = r.obj.split('.')[0];
        const im = files.get(file)?.imports.get(root);
        if (EXTERNAL_OBJS.has(root) || (im && !resolveModule(file, im.source))) return [];
        return allowGuess ? guess(r.prop) : [];
      }
      case 'this': return sure(r.cls && fnIn(file, `${r.cls}.${r.prop}`)) ?? (allowGuess ? guess(r.prop) : []);
      case 'external': return [{ id: externalNode(r.text), certainty: 'sure' }];
      default: return [];
    }
  }

  const addEdge = (from, to, kind, certainty, line, order) => { if (from && to) edges.push({ from, to, kind, certainty, line, order }); };

  // ---- calls ----
  for (const [file, { f }] of files) {
    for (const c of f.calls) {
      const allowGuess = c.kind === 'call' || c.kind === 'render';
      for (const t of resolveRef(file, c.callee, { allowGuess })) {
        if (t.id !== c.from) addEdge(c.from, t.id, c.kind, t.certainty, c.line);
      }
    }
  }

  // ---- Express: mounts, middleware, routes ----
  const mounts = new Map(); // `${file}::${obj}` -> { file, obj, path, line }
  const middleware = []; // { file, obj, path, line, refs }
  for (const [file, { f }] of files) {
    for (const u of f.uses) {
      for (const t of u.targets) {
        let key = null;
        if (t.t === 'require') { const m = resolveModule(file, t.source); if (m) key = `${m}::*`; }
        else if (t.t === 'id') {
          const s = symbolOf(file, t.name);
          if (s && s.local !== '*' && (files.get(s.file)?.f.expressVars[s.local] || (s.file !== file && files.get(s.file)?.f.routes.length))) key = `${s.file}::${s.local}`;
          else if (s && s.local === '*' && files.get(s.file)?.f.routes.length) key = `${s.file}::*`;
        }
        if (key && u.path) { if (!mounts.has(key)) mounts.set(key, { file, obj: u.obj, path: u.path, line: u.line }); }
        else if (!key) middleware.push({ file, obj: u.obj, path: u.path, line: u.line, ref: t });
      }
    }
  }
  const mountOf = (file, obj) => mounts.get(`${file}::${obj}`) ?? mounts.get(`${file}::*`);
  const joinPath = (a, b) => (a.replace(/\/$/, '') + (b === '/' ? '' : b)) || '/';
  function prefixOf(file, obj, seen = new Set()) {
    const m = mountOf(file, obj);
    if (!m || seen.has(m)) return '';
    seen.add(m);
    return joinPath(prefixOf(m.file, m.obj, seen), m.path);
  }
  function chainBefore(file, obj, line, fullPath, seen = new Set()) {
    const m = mountOf(file, obj);
    let chain = [];
    if (m && !seen.has(m)) { seen.add(m); chain = chainBefore(m.file, m.obj, m.line, fullPath, seen); }
    const own = middleware.filter((w) => w.file === file && w.obj === obj && w.line < line &&
      (!w.path || fullPath.startsWith(joinPath(prefixOf(file, obj), w.path))));
    return chain.concat(own);
  }

  const routes = [];
  for (const [file, { f }] of files) {
    for (const r of f.routes) {
      const fullPath = joinPath(prefixOf(file, r.obj), r.path);
      const node = { id: r.id, name: `${r.method} ${fullPath}`, label: `${r.method} ${fullPath}`, kind: 'route', file, line: r.line, endLine: r.line, entry: 'route', method: r.method, path: fullPath };
      nodes.set(r.id, node);
      routes.push(node);
      // The file that creates the top-level app "serves" every route mounted under it.
      let top = { file, obj: r.obj };
      for (let m = mountOf(top.file, top.obj), hops = 0; m && hops < 20; m = mountOf(top.file, top.obj), hops++) top = { file: m.file, obj: m.obj };
      addEdge(`${top.file}#<module>`, r.id, 'serves', 'sure', r.line);
      let order = 0;
      for (const w of chainBefore(file, r.obj, r.line, fullPath)) {
        for (const t of resolveRef(w.file, w.ref)) addEdge(r.id, t.id, 'middleware', t.certainty, w.line, order++);
      }
      for (const h of r.handlers) {
        const targets = resolveRef(file, h);
        if (!targets.length && h?.text) targets.push({ id: externalNode(h.text), certainty: 'possible' });
        for (const t of targets) addEdge(r.id, t.id, 'handler', t.certainty, r.line, order++);
      }
    }
  }

  // ---- HTTP calls -> routes ----
  const segs = (p) => p.replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0].split('/').filter(Boolean);
  function matchRoutes(url, method) {
    if (url == null) return null;
    let dynamicBase = false;
    if (url.startsWith(':param')) { url = url.slice(6); dynamicBase = true; }
    if (!url.startsWith('/') && !/^[a-z]+:\/\//i.test(url)) url = '/' + url;
    const u = segs(url);
    const found = [];
    for (const r of routes) {
      if (r.method !== 'ALL' && r.method !== method) continue;
      const s = segs(r.path);
      if (s.length !== u.length) continue;
      let ok = true, exact = !dynamicBase;
      for (let i = 0; i < s.length && ok; i++) {
        if (s[i].startsWith(':') || s[i] === '*') continue;
        if (u[i] === ':param') exact = false;
        else if (u[i] !== s[i]) ok = false;
      }
      if (ok) found.push({ id: r.id, certainty: exact ? 'sure' : 'possible' });
    }
    return found;
  }
  const unresolved = (id, item) => { const n = nodes.get(id); if (n) (n.unresolved ??= []).push(item); };
  for (const [, { f }] of files) {
    for (const x of f.fetches) {
      const found = matchRoutes(x.url, x.method);
      if (found?.length) for (const t of found) addEdge(x.from, t.id, 'http', t.certainty, x.line);
      else unresolved(x.from, { line: x.line, text: `${x.method} ${x.raw}`, reason: x.url == null ? 'dynamic URL' : 'no matching route' });
    }
  }

  // ---- events (addEventListener, JSX on*, el.onclick, emitter.on) ----
  for (const [file, { f }] of files) {
    for (const e of f.events) {
      nodes.set(e.id, { id: e.id, name: e.label, label: e.label, kind: 'event', file, line: e.line, endLine: e.line, entry: 'event' });
      addEdge(e.from, e.id, 'registers', 'sure', e.line);
      for (const h of e.handlers) for (const t of resolveRef(file, h)) addEdge(e.id, t.id, 'handler', t.certainty, e.line);
    }
  }

  // ---- HTML pages ----
  for (const [file, { f }] of files) {
    if (!f.html) continue;
    const pageId = `${file}#<module>`;
    const page = nodes.get(pageId);
    page.kind = 'page';
    page.entry = 'page';
    const scriptFiles = [];
    for (const s of f.html.srcs) {
      const rel = s.src.replace(/^\.?\//, '');
      const candidates = [path.posix.join(path.posix.dirname(file), s.src.startsWith('/') ? s.src.slice(1) : s.src), rel, `public/${rel}`];
      const target = candidates.find((c) => files.has(c));
      if (target) { scriptFiles.push(target); addEdge(pageId, `${target}#<module>`, 'script', 'sure', s.line); }
    }
    const scope = [file, ...scriptFiles];
    for (const e of f.html.inlineEvents) {
      nodes.set(e.id, { id: e.id, name: e.label, label: e.label, kind: 'event', file, line: e.line, endLine: e.line, entry: 'event', code: e.code });
      addEdge(pageId, e.id, 'registers', 'sure', e.line);
      for (const name of e.names) {
        const hit = scope.map((sf) => fnIn(sf, name)).find(Boolean);
        const targets = hit ? [{ id: hit, certainty: 'sure' }] : guess(name);
        for (const t of targets) addEdge(e.id, t.id, 'handler', t.certainty, e.line);
      }
    }
    for (const fm of f.html.forms) {
      nodes.set(fm.id, { id: fm.id, name: fm.label, label: fm.label, kind: 'event', file, line: fm.line, endLine: fm.line, entry: 'event' });
      addEdge(pageId, fm.id, 'registers', 'sure', fm.line);
      const found = matchRoutes(fm.url, fm.method);
      if (found?.length) for (const t of found) addEdge(fm.id, t.id, 'http', t.certainty, fm.line);
      else unresolved(fm.id, { line: fm.line, text: `${fm.method} ${fm.url}`, reason: 'no matching route' });
    }
  }

  // ---- startup entry points ----
  const startFiles = new Set();
  const startScript = pkg?.scripts?.start?.match(/node\s+(?:--\S+\s+)*([\w./-]+\.[mc]?[jt]s)/)?.[1];
  for (const p of [pkg?.main, startScript]) if (p) startFiles.add(path.posix.normalize(p.replace(/^\.\//, '')));
  for (const [file, { f }] of files) {
    const node = nodes.get(`${file}#<module>`);
    if (!node || node.entry) continue;
    if (f.flags.listen) node.entry = 'startup', node.entryNote = 'server start (listen)';
    else if (f.flags.reactRoot) node.entry = 'startup', node.entryNote = 'React root';
    else if (startFiles.has(file)) node.entry = 'startup', node.entryNote = 'package.json start';
  }

  // ---- adjacency ----
  const seenEdge = new Set();
  const out = new Map();
  const inn = new Map();
  for (const e of edges) {
    const key = `${e.from}|${e.to}|${e.kind}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    if (!out.has(e.from)) out.set(e.from, []);
    if (!inn.has(e.to)) inn.set(e.to, []);
    out.get(e.from).push(e);
    inn.get(e.to).push(e);
  }
  for (const list of out.values()) list.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || (a.line ?? 0) - (b.line ?? 0));

  return { nodes, out, inn, edgeCount: seenEdge.size };
}

// Tree of everything reachable forward (callees) or backward (callers) from a node.
export function trace(g, startId, direction = 'forward', maxDepth = 40) {
  if (!g.nodes.has(startId)) return null;
  const expanded = new Set();
  const used = new Set();
  const adj = direction === 'forward' ? g.out : g.inn;
  function build(id, edge, depth, onPath) {
    used.add(id);
    const item = { id, edge: edge ? { kind: edge.kind, certainty: edge.certainty, line: edge.line, file: g.nodes.get(edge.from)?.file } : null };
    if (onPath.has(id)) return { ...item, cycle: true };
    if (expanded.has(id)) return { ...item, repeat: (adj.get(id)?.length ?? 0) > 0 };
    expanded.add(id);
    const list = adj.get(id) ?? [];
    if (depth >= maxDepth) return { ...item, truncated: list.length > 0 };
    onPath.add(id);
    item.children = list.map((e) => build(direction === 'forward' ? e.to : e.from, e, depth + 1, onPath));
    onPath.delete(id);
    return item;
  }
  const root = build(startId, null, 0, new Set());
  return { direction, root, nodes: pick(g, used) };
}

// All simple paths from one node to another (forward), up to a limit.
export function between(g, fromId, toId, { maxPaths = 25, maxDepth = 40 } = {}) {
  if (!g.nodes.has(fromId) || !g.nodes.has(toId)) return null;
  const canReach = new Set([toId]);
  const queue = [toId];
  while (queue.length) for (const e of g.inn.get(queue.shift()) ?? []) if (!canReach.has(e.from)) { canReach.add(e.from); queue.push(e.from); }
  const paths = [];
  const used = new Set();
  const walk = (id, steps, onPath) => {
    if (paths.length >= maxPaths || steps.length > maxDepth) return;
    if (id === toId) { paths.push(steps.slice()); steps.forEach((s) => used.add(s.id)); return; }
    for (const e of g.out.get(id) ?? []) {
      if (!canReach.has(e.to) || onPath.has(e.to)) continue;
      onPath.add(e.to);
      steps.push({ id: e.to, edge: { kind: e.kind, certainty: e.certainty, line: e.line, file: g.nodes.get(e.from)?.file } });
      walk(e.to, steps, onPath);
      steps.pop();
      onPath.delete(e.to);
    }
  };
  if (canReach.has(fromId)) walk(fromId, [{ id: fromId, edge: null }], new Set([fromId]));
  used.add(fromId); used.add(toId);
  return { paths, nodes: pick(g, used) };
}

function pick(g, ids) {
  const o = {};
  for (const id of ids) {
    const n = g.nodes.get(id);
    if (n) o[id] = publicNode(n);
  }
  return o;
}
export function publicNode(n) {
  const { id, name, label, kind, file, line, endLine, entry, entryNote, unresolved, code, method, path } = n;
  return { id, name, label, kind, file, line, endLine, entry, entryNote, unresolved, code, method, path };
}
