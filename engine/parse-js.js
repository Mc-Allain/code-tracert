// Per-file analysis of JS/TS/JSX/TSX with the TypeScript Compiler API (syntax only).
// Produces "facts" for one file: functions, calls, imports/exports, Express routes,
// events and HTTP calls. Facts never refer to other files' contents, so a file is
// re-parsed only when it changes; linking across files happens in graph.js.
import ts from 'typescript';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head']);
const CLIENT_OBJS = new Set(['axios', 'api', 'http', 'client', 'request', '$http']);
const REACT_WRAPPERS = new Set(['memo', 'forwardRef', 'useCallback', 'useMemo', 'observer']);
const EXPRESS_NAME = /^(app|router|\w*Router)$/;

export function scriptKindFor(file) {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.(ts|mts|cts)$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX; // plain JS may contain JSX
}

export function parseScript(file, source, kind = scriptKindFor(file)) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const lineAt = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const startLine = (n) => lineAt(n.getStart(sf));
  const endLine = (n) => lineAt(n.getEnd());
  const txt = (n) => n.getText(sf);
  const moduleId = `${file}#<module>`;

  const facts = {
    functions: [{ id: moduleId, name: '<module>', kind: 'module', line: 1, endLine: lineAt(source.length) }],
    calls: [], imports: [], exports: [], routes: [], uses: [], events: [], fetches: [],
    symbols: [], newVars: {}, expressVars: {}, clientVars: [], flags: {},
  };
  const registered = new Map(); // function node -> handler name (anonymous handlers that become graph nodes)
  const scope = [{ id: moduleId, name: '<module>' }];
  const current = () => scope[scope.length - 1];

  const unwrap = (e) => {
    while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isAwaitExpression(e))) e = e.expression;
    return e;
  };
  const isFnExpr = (n) => n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
  const isFn = (n) => isFnExpr(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) ||
    ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n);
  const propText = (name) => (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name)) ? name.text : txt(name);
  const strOf = (e) => (e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))) ? e.text : null;

  function classOf(n) {
    for (let p = n.parent; p; p = p.parent) if (ts.isClassLike(p)) return p.name ? p.name.text : 'class';
    return null;
  }
  function objOwner(obj) {
    const p = obj.parent;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    return null; // module.exports = {...} or an unnamed object: functions keep their plain name
  }
  // A simple dotted chain (a.b.c / this.x) as text, or null when it is something dynamic.
  function chainText(e) {
    e = unwrap(e);
    if (ts.isIdentifier(e)) return e.text;
    if (e.kind === ts.SyntaxKind.ThisKeyword) return 'this';
    if (ts.isPropertyAccessExpression(e)) { const l = chainText(e.expression); return l ? `${l}.${e.name.text}` : null; }
    return null;
  }

  // A reference to something callable, resolved later by the linker.
  function ref(e) {
    e = unwrap(e);
    if (!e) return null;
    if (ts.isIdentifier(e)) return { t: 'id', name: e.text };
    if (ts.isPropertyAccessExpression(e)) {
      const prop = e.name.text;
      if (e.expression.kind === ts.SyntaxKind.ThisKeyword) return { t: 'this', prop, cls: classOf(e) };
      const obj = chainText(e.expression);
      return obj ? { t: 'member', obj, prop } : { t: 'dyn', text: txt(e).slice(0, 80) };
    }
    if (ts.isCallExpression(e)) {
      // fn.bind(this) -> fn
      if (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'bind') return ref(e.expression.expression);
      if (ts.isIdentifier(e.expression) && e.expression.text === 'require' && strOf(e.arguments[0])) return { t: 'require', source: strOf(e.arguments[0]) };
      return { t: 'external', text: txt(e).replace(/\s+/g, ' ').slice(0, 60) };
    }
    return { t: 'dyn', text: txt(e).replace(/\s+/g, ' ').slice(0, 80) };
  }

  // Registers an inline function as a named handler node and returns its reference.
  function handlerRef(arg, label) {
    const a = unwrap(arg);
    if (isFnExpr(a)) {
      registered.set(a, label);
      return { t: 'node', id: `${file}#${label}:${startLine(a)}` };
    }
    return ref(a);
  }

  function urlOf(e) {
    e = unwrap(e);
    if (!e) return null;
    const s = strOf(e);
    if (s != null) return s;
    if (ts.isTemplateExpression(e)) {
      let out = e.head.text;
      for (const span of e.templateSpans) out += ':param' + span.literal.text;
      return out;
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = urlOf(e.left);
      if (l == null) return ':param' + (urlOf(e.right) ?? '');
      return l + (urlOf(e.right) ?? ':param');
    }
    return null;
  }
  function methodOf(opts) {
    opts = unwrap(opts);
    if (!opts || !ts.isObjectLiteralExpression(opts)) return null;
    for (const p of opts.properties) {
      if (ts.isPropertyAssignment(p) && propText(p.name) === 'method') return strOf(p.initializer)?.toUpperCase() ?? null;
    }
    return null;
  }

  function nameFor(n) {
    const reg = registered.get(n);
    if (reg) return { name: reg, kind: 'handler' };
    if (ts.isFunctionDeclaration(n)) return { name: n.name ? n.name.text : 'default' };
    const cls = classOf(n);
    if (ts.isConstructorDeclaration(n)) return { name: `${cls}.constructor`, kind: 'method' };
    if (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      const m = propText(n.name);
      if (ts.isClassLike(n.parent)) return { name: `${cls}.${m}`, kind: 'method' };
      const owner = ts.isObjectLiteralExpression(n.parent) ? objOwner(n.parent) : null;
      return { name: owner ? `${owner}.${m}` : m, kind: owner ? 'method' : undefined };
    }
    const p = n.parent;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return { name: p.name.text };
    if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent)) {
      const owner = objOwner(p.parent);
      const m = propText(p.name);
      return { name: owner ? `${owner}.${m}` : m, kind: owner ? 'method' : undefined };
    }
    if (ts.isPropertyDeclaration(p) && ts.isClassLike(p.parent)) return { name: `${cls}.${propText(p.name)}`, kind: 'method' };
    if (ts.isBinaryExpression(p) && p.right === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const l = txt(p.left);
      const m = l.match(/^(?:module\.)?exports\.([\w$]+)$/);
      if (m) return { name: m[1] };
      if (l === 'module.exports') return { name: 'default' };
      if (/^[\w$.]+$/.test(l)) return { name: l.replace(/^this\./, `${cls ?? 'this'}.`) };
    }
    if (ts.isExportAssignment(p)) return { name: 'default' };
    if (ts.isCallExpression(p) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) {
      const callee = txt(p.expression).split('.').pop();
      if (REACT_WRAPPERS.has(callee)) return { name: p.parent.name.text };
    }
    return null; // anonymous callback: its calls belong to the enclosing function
  }

  const hasMod = (n, k) => !!ts.getModifiers?.(n)?.some((m) => m.kind === k);
  function exportDecl(n, name) {
    if (!hasMod(n, ts.SyntaxKind.ExportKeyword)) return;
    facts.exports.push({ name: hasMod(n, ts.SyntaxKind.DefaultKeyword) ? 'default' : name, local: name });
  }

  const isExpressVar = (name) => !!name && (facts.expressVars[name] || EXPRESS_NAME.test(name));
  const isClientVar = (name) => !!name && (CLIENT_OBJS.has(name) || facts.clientVars.includes(name));

  function onCall(n) {
    const callee = unwrap(n.expression);
    const args = n.arguments;
    const line = startLine(n);
    const from = current().id;

    if (ts.isIdentifier(callee) && callee.text === 'require') return true;
    if (ts.isIdentifier(callee) && callee.text === 'fetch' || (ts.isPropertyAccessExpression(callee) && txt(callee) === 'window.fetch')) {
      facts.fetches.push({ from, line, url: urlOf(args[0]), method: methodOf(args[1]) ?? 'GET', raw: args[0] ? txt(args[0]).slice(0, 80) : '' });
      return false;
    }
    if (/(^|\.)(createRoot|hydrateRoot)$|^ReactDOM\.render$/.test(chainText(callee) ?? '')) facts.flags.reactRoot = true;

    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      const obj = chainText(callee.expression);
      const path0 = urlOf(args[0]);

      // Express: app.get('/path', mw, handler)
      if (HTTP_METHODS.has(method) && isExpressVar(obj) && path0 != null && /^[/*]/.test(path0) && args.length > 1) {
        const M = method.toUpperCase();
        const handlers = args.slice(1).map((a, i) => handlerRef(a, `${M} ${path0} handler${i ? ` ${i + 1}` : ''}`));
        facts.routes.push({ id: `route:${file}:${line}:${M} ${path0}`, method: M, path: path0, obj, line, handlers });
        return true;
      }
      // Express: app.use([path], ...middleware | router)
      if (method === 'use' && isExpressVar(obj)) {
        const hasPath = path0 != null && args.length > 1;
        const targets = args.slice(hasPath ? 1 : 0).map((a, i) => handlerRef(a, `middleware ${hasPath ? path0 + ' ' : ''}${i + 1}`));
        facts.uses.push({ obj, path: hasPath ? path0 : null, targets, line });
        return true;
      }
      if (method === 'listen' && isExpressVar(obj)) facts.flags.listen = true;

      // HTTP client: axios.get('/api/x')
      if (HTTP_METHODS.has(method) && isClientVar(obj) && args.length) {
        facts.fetches.push({ from, line, url: path0, method: method.toUpperCase(), raw: txt(args[0]).slice(0, 80) });
        return false;
      }
      // Events: el.addEventListener('click', fn) / emitter.on('x', fn)
      if ((method === 'addEventListener' || method === 'on') && strOf(args[0]) && args[1]) {
        const evt = strOf(args[0]);
        const target = (obj ?? txt(callee.expression)).replace(/\s+/g, ' ').slice(0, 50);
        const label = `${evt} on ${target}`;
        facts.events.push({ id: `event:${file}:${line}:${evt}`, label, line, from, handlers: [handlerRef(args[1], `on ${evt} (${target})`)] });
        return true;
      }
    }

    const r = ref(callee);
    if (r && (r.t === 'id' || r.t === 'member' || r.t === 'this')) facts.calls.push({ from, callee: r, line, kind: 'call' });
    // Named functions passed as callbacks: arr.map(format), setTimeout(tick)
    for (const a of args) {
      const u = unwrap(a);
      if (u && ts.isIdentifier(u)) facts.calls.push({ from, callee: { t: 'id', name: u.text }, line, kind: 'callback' });
    }
    return false;
  }

  function onJsxElement(tagNode, attributes, n) {
    const tag = txt(tagNode);
    const line = startLine(n);
    const from = current().id;
    const isComponent = /^[A-Z]/.test(tag) || tag.includes('.');
    if (isComponent) facts.calls.push({ from, callee: ref(tagNode), line, kind: 'render' });
    let idAttr = '';
    for (const a of attributes.properties) {
      if (ts.isJsxAttribute(a) && propText(a.name) === 'id' && a.initializer && ts.isStringLiteral(a.initializer)) idAttr = `#${a.initializer.text}`;
    }
    for (const a of attributes.properties) {
      if (!ts.isJsxAttribute(a)) continue;
      const attr = propText(a.name);
      if (!/^on[A-Z]/.test(attr) || !a.initializer || !ts.isJsxExpression(a.initializer) || !a.initializer.expression) continue;
      const aline = startLine(a);
      if (isComponent) {
        const h = handlerRef(a.initializer.expression, `${attr} → <${tag}> in ${current().name}`);
        if (h && h.t !== 'dyn' && h.t !== 'external') facts.calls.push({ from, callee: h, line: aline, kind: 'prop' });
      } else {
        const label = `${attr} on <${tag}${idAttr}> in ${current().name}`;
        facts.events.push({ id: `event:${file}:${aline}:${attr}`, label, line: aline, from, handlers: [handlerRef(a.initializer.expression, `${attr} <${tag}${idAttr}>`)] });
      }
    }
  }

  function onVariable(d) {
    if (!ts.isVariableDeclaration(d) || !d.initializer) return;
    const init = unwrap(d.initializer);
    const reqSource = (e) => (e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'require') ? strOf(e.arguments[0]) : null;
    if (ts.isObjectBindingPattern(d.name)) {
      const src = reqSource(init);
      if (src) for (const el of d.name.elements) {
        if (ts.isIdentifier(el.name)) facts.imports.push({ local: el.name.text, imported: el.propertyName ? propText(el.propertyName) : el.name.text, source: src });
      }
      return;
    }
    if (!ts.isIdentifier(d.name)) return;
    const name = d.name.text;
    let src = reqSource(init);
    if (src) { facts.imports.push({ local: name, imported: '*', source: src }); return; }
    if (ts.isPropertyAccessExpression(init) && (src = reqSource(unwrap(init.expression)))) {
      facts.imports.push({ local: name, imported: init.name.text, source: src });
      return;
    }
    if (scope.length === 1) facts.symbols.push(name);
    if (ts.isCallExpression(init)) {
      const c = chainText(init.expression) ?? '';
      if (c === 'express') facts.expressVars[name] = 'app';
      else if (/(^|\.)Router$/.test(c)) facts.expressVars[name] = 'router';
      else if (/^axios\.create$/.test(c)) facts.clientVars.push(name);
    }
    if (ts.isNewExpression(init) && ts.isIdentifier(init.expression)) facts.newVars[name] = init.expression.text;
  }

  function onAssignment(n) {
    const l = txt(n.left);
    const right = unwrap(n.right);
    if (l === 'module.exports') {
      if (ts.isIdentifier(right)) {
        facts.exports.push({ name: '*', local: right.text }, { name: 'default', local: right.text });
      } else if (ts.isObjectLiteralExpression(right)) {
        for (const p of right.properties) {
          if (ts.isShorthandPropertyAssignment(p)) facts.exports.push({ name: p.name.text, local: p.name.text });
          else if (ts.isPropertyAssignment(p)) {
            const v = unwrap(p.initializer);
            const key = propText(p.name);
            facts.exports.push({ name: key, local: ts.isIdentifier(v) ? v.text : key });
          } else if (ts.isMethodDeclaration(p)) facts.exports.push({ name: propText(p.name), local: propText(p.name) });
        }
      } else if (ts.isNewExpression(right) && ts.isIdentifier(right.expression)) {
        facts.exports.push({ name: '*', newOf: right.expression.text }, { name: 'default', newOf: right.expression.text });
      } else if (isFnExpr(right)) {
        facts.exports.push({ name: '*', local: 'default' }, { name: 'default', local: 'default' });
      } else if (ts.isCallExpression(right) && ts.isIdentifier(right.expression) && right.expression.text === 'require' && strOf(right.arguments[0])) {
        facts.exports.push({ star: true, from: strOf(right.arguments[0]) });
      }
      return;
    }
    const m = l.match(/^(?:module\.)?exports\.([\w$]+)$/);
    if (m) {
      facts.exports.push({ name: m[1], local: ts.isIdentifier(right) ? right.text : m[1] });
      return;
    }
    // el.onclick = handler
    const ev = l.match(/^(.+)\.on([a-z]+)$/);
    if (ev && (isFnExpr(right) || ts.isIdentifier(right))) {
      const line = startLine(n);
      facts.events.push({ id: `event:${file}:${line}:${ev[2]}`, label: `${ev[2]} on ${ev[1]}`, line, from: current().id, handlers: [handlerRef(right, `on${ev[2]} (${ev[1]})`)] });
    }
  }

  function visit(n) {
    if (ts.isClassDeclaration(n) && n.name) {
      facts.symbols.push(n.name.text);
      exportDecl(n, n.name.text);
    }
    if (isFn(n)) {
      const nm = nameFor(n);
      if (nm) {
        const line = startLine(n);
        const id = `${file}#${nm.name}:${line}`;
        const kind = nm.kind ?? (/^[A-Z]/.test(nm.name) && !nm.name.includes('.') ? 'component' : 'function');
        facts.functions.push({ id, name: nm.name, kind, line, endLine: endLine(n) });
        if (ts.isFunctionDeclaration(n)) exportDecl(n, nm.name);
        scope.push({ id, name: nm.name });
        ts.forEachChild(n, visit);
        scope.pop();
        return;
      }
    }

    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const source = n.moduleSpecifier.text;
      const c = n.importClause;
      if (c?.name) facts.imports.push({ local: c.name.text, imported: 'default', source });
      const b = c?.namedBindings;
      if (b && ts.isNamespaceImport(b)) facts.imports.push({ local: b.name.text, imported: '*', source });
      if (b && ts.isNamedImports(b)) for (const el of b.elements) {
        facts.imports.push({ local: el.name.text, imported: el.propertyName ? el.propertyName.text : el.name.text, source });
      }
      return;
    }
    if (ts.isExportDeclaration(n)) {
      const from = n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : null;
      if (!n.exportClause && from) facts.exports.push({ star: true, from });
      else if (n.exportClause && ts.isNamedExports(n.exportClause)) for (const el of n.exportClause.elements) {
        const local = el.propertyName ? el.propertyName.text : el.name.text;
        facts.exports.push(from ? { name: el.name.text, from, imported: local } : { name: el.name.text, local });
      }
      return;
    }
    if (ts.isExportAssignment(n)) {
      const e = unwrap(n.expression);
      if (ts.isIdentifier(e)) facts.exports.push({ name: 'default', local: e.text });
      else if (isFnExpr(e)) facts.exports.push({ name: 'default', local: 'default' });
      else if (ts.isCallExpression(e) && e.arguments[0] && ts.isIdentifier(e.arguments[0])) facts.exports.push({ name: 'default', local: e.arguments[0].text });
    }
    if (ts.isVariableStatement(n) && hasMod(n, ts.SyntaxKind.ExportKeyword)) {
      for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name)) facts.exports.push({ name: d.name.text, local: d.name.text });
    }
    if (ts.isVariableDeclaration(n)) onVariable(n);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) onAssignment(n);
    if (ts.isCallExpression(n)) onCall(n);
    if (ts.isJsxSelfClosingElement(n)) onJsxElement(n.tagName, n.attributes, n);
    if (ts.isJsxOpeningElement(n)) onJsxElement(n.tagName, n.attributes, n);

    ts.forEachChild(n, visit);
  }

  visit(sf);
  return facts;
}
