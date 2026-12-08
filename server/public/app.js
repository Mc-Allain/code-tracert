// code-tracert UI (plain JS). Talks to the server's JSON API only.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

const state = {
  projects: [],
  projectId: store.get('ct.project'),
  entries: [],
  current: null,      // node id the trace starts from
  direction: 'forward',
  selected: null,     // row element
  start: null, end: null, // "between" points: { id, label }
  mode: 'trace',      // 'trace' | 'between'
};

const EDGE_WORDS = {
  forward: { call: 'calls', render: 'renders', callback: 'callback', prop: 'passes', handler: 'handler', middleware: 'middleware', http: 'HTTP', registers: 'registers', script: 'loads', serves: 'serves' },
  backward: { call: 'called by', render: 'rendered by', callback: 'passed by', prop: 'passed by', handler: 'handler of', middleware: 'middleware of', http: 'requested by', registers: 'registered by', script: 'loaded by', serves: 'served by' },
};
const GROUPS = [['startup', 'Startup'], ['page', 'Pages'], ['route', 'Routes'], ['event', 'Events']];

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const P = () => `/api/projects/${state.projectId}`;
const status = (text) => { $('status').textContent = text; };

function badge(n) {
  const kind = n.entry === 'startup' ? 'startup' : n.kind;
  const text = n.kind === 'route' ? n.method : n.entry === 'startup' ? 'start' : n.kind === 'function' ? 'fn' : n.kind;
  return `<span class="badge ${esc(kind)}">${esc(text)}</span>`;
}
const where = (n) => (n.file ? `${n.file}${n.line ? ':' + n.line : ''}` : 'outside the project');
function displayLabel(n) {
  if (n.kind === 'route') return n.path;
  return n.label;
}

// ---------- projects ----------
async function loadProjects() {
  state.projects = await api('GET', '/api/projects');
  if (!state.projects.some((p) => p.id === state.projectId)) state.projectId = state.projects[0]?.id ?? null;
  renderProjects();
  await openProject();
}
function renderProjects() {
  const sel = $('projectSelect');
  sel.innerHTML = state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  sel.value = state.projectId ?? '';
  const has = state.projects.length > 0;
  $('empty').hidden = has;
  $('main').hidden = !has;
  for (const id of ['projectSelect', 'removeProjectBtn', 'analyseBtn', 'fullBtn']) $(id).disabled = !has;
}
function currentProject() { return state.projects.find((p) => p.id === state.projectId); }

async function openProject() {
  store.set('ct.project', state.projectId ?? '');
  state.current = null; state.start = null; state.end = null; state.mode = 'trace';
  updateBetween();
  clearTrace('Pick an entry point on the left, or search for any function.');
  clearSource();
  const p = currentProject();
  if (!p) { status(''); return; }
  if (!p.lastAnalysis) {
    state.entries = [];
    $('sideList').innerHTML = `<div class="side-note">This project hasn't been analysed yet.<br><br><button class="primary" onclick="analyse(false)">Analyse now</button></div>`;
    status(p.root);
    return;
  }
  status(`Analysed ${new Date(p.lastAnalysis.at).toLocaleString()} · ${p.lastAnalysis.files} files`);
  await loadEntries();
}

async function analyse(full) {
  const p = currentProject();
  if (!p) return;
  $('analyseBtn').disabled = $('fullBtn').disabled = true;
  status(full ? 'Running full re-analysis…' : 'Analysing changes…');
  try {
    const r = await api('POST', `${P()}/analyse`, { full });
    const what = r.full ? `full analysis (${r.reason})` : `${r.added} added, ${r.changed} changed, ${r.removed} removed, ${r.unchanged} unchanged`;
    status(`${what} · ${r.nodes} nodes, ${r.edges} links · ${r.ms} ms${r.errors ? ` · ${r.errors} file errors` : ''}`);
    p.lastAnalysis = { at: r.at, files: r.files, nodes: r.nodes, edges: r.edges, ms: r.ms };
    await loadEntries();
    if (state.current) await showTrace(state.current);
  } catch (e) {
    status(e.message);
  } finally {
    $('analyseBtn').disabled = $('fullBtn').disabled = false;
  }
}

// ---------- sidebar ----------
async function loadEntries() {
  state.entries = await api('GET', `${P()}/entries`);
  renderSide();
}
function itemHtml(n) {
  return `<div class="item${n.id === state.current ? ' active' : ''}" data-id="${esc(n.id)}" title="${esc(n.label)}">
    ${badge(n)}<span class="label">${esc(displayLabel(n))}</span>
    <span class="where">${esc(n.entryNote ? `${n.entryNote} · ` : '')}${esc(where(n))}</span></div>`;
}
let searchTimer = null;
async function renderSide() {
  const q = $('searchInput').value.trim();
  const list = $('sideList');
  if (q) {
    const results = await api('GET', `${P()}/search?q=${encodeURIComponent(q)}`);
    list.innerHTML = `<div class="group-title"><span>Search results</span><span>${results.length}</span></div>` +
      (results.length ? results.map(itemHtml).join('') : '<div class="side-note">Nothing matches.</div>');
    return;
  }
  if (!state.entries.length) { list.innerHTML = '<div class="side-note">No entry points found. Search for a function to trace it.</div>'; return; }
  list.innerHTML = GROUPS.map(([key, title]) => {
    const items = state.entries.filter((e) => e.entry === key);
    return items.length ? `<div class="group-title"><span>${title}</span><span>${items.length}</span></div>${items.map(itemHtml).join('')}` : '';
  }).join('');
}

// ---------- trace ----------
function clearTrace(note) {
  $('traceHeader').innerHTML = '';
  $('tree').innerHTML = `<div class="tree-note">${esc(note)}</div>`;
}
async function showTrace(id) {
  state.current = id;
  state.mode = 'trace';
  document.querySelectorAll('.item').forEach((el) => el.classList.toggle('active', el.dataset.id === id));
  const t = await api('GET', `${P()}/trace?id=${encodeURIComponent(id)}&dir=${state.direction}`);
  const root = t.nodes[id];
  $('traceHeader').innerHTML = `${badge(root)}<h2>${esc(root.label)}</h2><span class="where">${esc(where(root))}${root.entryNote ? ' · ' + esc(root.entryNote) : ''}</span>`;
  const tree = $('tree');
  tree.innerHTML = '';
  const count = countTree(t.root) - 1;
  if (!t.root.children?.length) {
    tree.innerHTML = `<div class="tree-note">${state.direction === 'forward' ? 'This doesn\'t lead to anything the analysis can see.' : 'Nothing found that leads here.'}</div>`;
  } else {
    tree.appendChild(renderNode(t.root, t.nodes, 0, true));
    const note = document.createElement('div');
    note.className = 'tree-note';
    note.textContent = `${count} step${count === 1 ? '' : 's'} ${state.direction === 'forward' ? 'reachable from here' : 'leading here'}.`;
    tree.appendChild(note);
  }
  selectRow(tree.querySelector('.row'), root, null);
}
function countTree(it) { return 1 + (it.children ?? []).reduce((a, c) => a + countTree(c), 0); }

function rowHtml(it, n, depth, hasKids, open) {
  const words = EDGE_WORDS[state.direction];
  const edge = it.edge ? `<span class="edge ${it.edge.certainty}">${esc(words[it.edge.kind] ?? it.edge.kind)}</span>` : '';
  const tags = [
    it.edge?.certainty === 'possible' ? '<span class="tag" title="Matched by name or a partial URL, not proven">possible</span>' : '',
    it.repeat ? '<span class="tag info" title="Its links are already shown earlier in this tree">↻ shown above</span>' : '',
    it.cycle ? '<span class="tag info" title="Loops back to a step on this path">⟲ loop</span>' : '',
    n.unresolved?.length ? `<span class="tag" title="Calls the analysis can't link">${n.unresolved.length} unresolved</span>` : '',
  ].join('');
  return `<span class="toggle">${hasKids ? (open ? '▾' : '▸') : ''}</span>${edge}${badge(n)}<span class="name">${esc(displayLabel(n))}</span>${tags}<span class="where">${esc(where(n))}</span>`;
}

// Each level is an indented box with a guide line (dashed when the link is "possible").
function renderNode(it, nodes, depth, open) {
  const n = nodes[it.id];
  const wrap = document.createElement('div');
  const row = document.createElement('div');
  const kids = it.children ?? [];
  row.className = 'row';
  row.style.paddingLeft = depth === 0 ? '8px' : '4px';
  row.innerHTML = rowHtml(it, n, depth, kids.length > 0, open);
  wrap.appendChild(row);
  let box = null;
  if (kids.length) {
    box = document.createElement('div');
    box.className = 'children';
    box.style.marginLeft = depth === 0 ? '16px' : '12px';
    for (const c of kids) {
      const child = renderNode(c, nodes, depth + 1, depth < 8);
      if (c.edge?.certainty === 'possible') child.classList.add('children', 'possible-branch');
      box.appendChild(child);
    }
    box.hidden = !open;
    wrap.appendChild(box);
  }
  row.addEventListener('click', (ev) => {
    if (box && (ev.target.classList.contains('toggle') || row.classList.contains('selected'))) {
      box.hidden = !box.hidden;
      row.querySelector('.toggle').textContent = box.hidden ? '▸' : '▾';
    }
    selectRow(row, n, it.edge);
  });
  row.addEventListener('dblclick', () => showTrace(n.id));
  return wrap;
}

// ---------- between ----------
function updateBetween() {
  const s = state.start, e = state.end;
  $('betweenInfo').textContent = s || e ? `${s ? s.label : '(start?)'} → ${e ? e.label : '(end?)'}` : '';
  $('betweenBtn').disabled = !(s && e);
  $('betweenClearBtn').hidden = !(s || e);
}
async function showBetween() {
  state.mode = 'between';
  const r = await api('GET', `${P()}/between?from=${encodeURIComponent(state.start.id)}&to=${encodeURIComponent(state.end.id)}`);
  $('traceHeader').innerHTML = `<h2>Paths: ${esc(state.start.label)} → ${esc(state.end.label)}</h2><span class="where">${r.paths.length} path${r.paths.length === 1 ? '' : 's'} found (forward)</span>`;
  const tree = $('tree');
  tree.innerHTML = r.paths.length ? '' : '<div class="tree-note">No path found from the start to the end. Try swapping them, or check the backward trace.</div>';
  const prev = state.direction;
  state.direction = 'forward';
  r.paths.forEach((steps, i) => {
    const card = document.createElement('div');
    card.className = 'path-card';
    card.innerHTML = `<div class="path-title">Path ${i + 1} · ${steps.length - 1} step${steps.length === 2 ? '' : 's'}</div>`;
    steps.forEach((s) => {
      const n = r.nodes[s.id];
      const row = document.createElement('div');
      row.className = 'row';
      row.style.paddingLeft = '8px';
      row.innerHTML = rowHtml(s, n, 0, false, false);
      row.addEventListener('click', () => selectRow(row, n, s.edge));
      row.addEventListener('dblclick', () => showTrace(n.id));
      card.appendChild(row);
    });
    tree.appendChild(card);
  });
  state.direction = prev;
  selectRow(tree.querySelector('.row'), r.nodes[state.start.id], null);
}

// ---------- source ----------
function clearSource() {
  $('sourceHeader').innerHTML = 'Select a row to see its code';
  $('source').innerHTML = '';
  $('unresolved').hidden = true;
}
let selectedNode = null;
async function selectRow(row, n, edge) {
  state.selected?.classList.remove('selected');
  state.selected = row;
  row?.classList.add('selected');
  selectedNode = n;
  const un = $('unresolved');
  un.hidden = !n.unresolved?.length;
  if (n.unresolved?.length) {
    un.innerHTML = `<strong>Can't be linked for sure:</strong><ul>${n.unresolved.map((u) => `<li>line ${u.line}: <code>${esc(u.text)}</code> (${esc(u.reason)})</li>`).join('')}</ul>`;
  }
  if (!n.file) {
    $('sourceHeader').innerHTML = `${badge(n)} <span>${esc(n.label)}</span> <span class="muted">is outside the project (a package or built-in)</span>`;
    $('source').innerHTML = '';
    return;
  }
  // Show the node's own code; for a link, also mark the line where the link happens.
  const start = Math.max(1, (n.line ?? 1) - 2);
  const end = Math.max(n.endLine ?? n.line ?? 1, (n.line ?? 1)) + 2;
  const src = await api('GET', `${P()}/source?file=${encodeURIComponent(n.file)}&start=${start}&end=${end}`);
  if (selectedNode !== n) return;
  $('sourceHeader').innerHTML = `${badge(n)} <span class="file">${esc(n.file)}:${n.line ?? ''}</span>` +
    (edge?.file && edge.line ? ` <button class="ghost small" id="callSiteBtn" title="Show where this link happens">Link at ${esc(edge.file)}:${edge.line}</button>` : '');
  renderSource(src, n.line, n.endLine ?? n.line, null);
  $('callSiteBtn')?.addEventListener('click', async () => {
    const s = await api('GET', `${P()}/source?file=${encodeURIComponent(edge.file)}&start=${Math.max(1, edge.line - 8)}&end=${edge.line + 8}`);
    $('sourceHeader').innerHTML = `<span class="muted">Link at</span> <span class="file">${esc(edge.file)}:${edge.line}</span> <button class="ghost small" id="backBtn">Back to ${esc(n.label)}</button>`;
    renderSource(s, null, null, edge.line);
    $('backBtn').addEventListener('click', () => selectRow(row, n, edge));
  });
}
function renderSource(src, hlFrom, hlTo, callLine) {
  const pre = $('source');
  pre.innerHTML = src.lines.map((text, i) => {
    const ln = src.start + i;
    const cls = ln === callLine ? ' call' : hlFrom && ln >= hlFrom && ln <= hlTo ? ' hl' : '';
    return `<span class="ln${cls}"><span class="num">${ln}</span>${esc(text)}</span>`;
  }).join('');
  pre.querySelector('.call')?.scrollIntoView({ block: 'center' });
  if (!callLine) pre.scrollTop = 0;
}

// ---------- add project dialog ----------
function openAdd() {
  $('addRoot').value = '';
  $('addName').value = '';
  $('addAnalyse').checked = true;
  $('addError').hidden = true;
  $('addDialog').showModal();
  $('addRoot').focus();
}
async function browse() {
  $('browseBtn').disabled = true;
  $('browseBtn').textContent = 'Waiting…';
  try {
    const r = await api('POST', '/api/pick-folder');
    if (r.path) $('addRoot').value = r.path;
  } finally {
    $('browseBtn').disabled = false;
    $('browseBtn').textContent = 'Browse…';
  }
}
async function submitAdd(ev) {
  ev.preventDefault();
  $('addSubmit').disabled = true;
  $('addError').hidden = true;
  if ($('addAnalyse').checked) $('addSubmit').textContent = 'Adding and analysing…';
  try {
    const r = await api('POST', '/api/projects', { root: $('addRoot').value, name: $('addName').value, analyse: $('addAnalyse').checked });
    $('addDialog').close();
    state.projectId = r.project.id;
    await loadProjects();
    if (r.analysis) status(`First analysis: ${r.analysis.files} files · ${r.analysis.nodes} nodes, ${r.analysis.edges} links · ${r.analysis.ms} ms`);
  } catch (e) {
    $('addError').textContent = e.message;
    $('addError').hidden = false;
  } finally {
    $('addSubmit').disabled = false;
    $('addSubmit').textContent = 'Add project';
  }
}

// ---------- wiring ----------
$('projectSelect').addEventListener('change', (e) => { state.projectId = e.target.value; openProject(); });
$('addProjectBtn').addEventListener('click', openAdd);
$('emptyAddBtn').addEventListener('click', openAdd);
$('removeProjectBtn').addEventListener('click', async () => {
  const p = currentProject();
  if (!p || !confirm(`Remove "${p.name}" from code-tracert? Its folder and files are not touched.`)) return;
  await api('DELETE', P());
  state.projectId = null;
  await loadProjects();
});
$('analyseBtn').addEventListener('click', () => analyse(false));
$('fullBtn').addEventListener('click', () => analyse(true));
$('browseBtn').addEventListener('click', browse);
$('addCancel').addEventListener('click', () => $('addDialog').close());
$('addForm').addEventListener('submit', submitAdd);
$('searchInput').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderSide, 150); });
$('sideList').addEventListener('click', (e) => { const item = e.target.closest('.item'); if (item) showTrace(item.dataset.id); });
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
  state.direction = b.dataset.dir;
  document.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('active', x === b));
  if (state.current) showTrace(state.current);
}));
const pointOf = () => selectedNode && { id: selectedNode.id, label: displayLabel(selectedNode) };
$('setStartBtn').addEventListener('click', () => { if (pointOf()) { state.start = pointOf(); updateBetween(); } });
$('setEndBtn').addEventListener('click', () => { if (pointOf()) { state.end = pointOf(); updateBetween(); } });
$('betweenBtn').addEventListener('click', showBetween);
$('betweenClearBtn').addEventListener('click', () => { state.start = state.end = null; updateBetween(); if (state.current) showTrace(state.current); });

loadProjects().catch((e) => status(e.message));
