// Per-file analysis of HTML: <script src>, inline <script> code, inline on* handlers
// and <form action>. Inline scripts are parsed by the JS parser on a copy of the page
// where everything outside the scripts is blanked, so line numbers stay correct.
import ts from 'typescript';
import { parseScript } from './parse-js.js';

const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'return', 'function', 'typeof', 'new', 'catch']);

export function parseHtml(file, source) {
  const lineAt = (idx) => source.slice(0, idx).split('\n').length;
  const scriptRanges = [];
  const srcs = [];
  let blanked = source.replace(/[^\n]/g, ' ');

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  for (let m; (m = scriptRe.exec(source));) {
    const attrs = m[1];
    const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    scriptRanges.push([m.index, m.index + m[0].length]);
    if (src) { srcs.push({ src: src[1], line: lineAt(m.index) }); continue; }
    if (/\btype\s*=\s*["'](?!module|text\/javascript)[^"']*["']/i.test(attrs)) continue; // JSON, templates
    const start = m.index + m[0].indexOf('>') + 1;
    blanked = blanked.slice(0, start) + m[2] + blanked.slice(start + m[2].length);
  }

  const facts = parseScript(file, blanked, ts.ScriptKind.JS);
  const inScript = (i) => scriptRanges.some(([a, b]) => i > a && i < b);
  const inlineEvents = [];
  const forms = [];

  const tagRe = /<([a-zA-Z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (let m; (m = tagRe.exec(source));) {
    if (inScript(m.index)) continue;
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const line = lineAt(m.index);
    const id = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i);
    const where = `<${tag}${id ? '#' + id[1] : ''}>`;
    const attrRe = /\s(on[a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    for (let a; (a = attrRe.exec(attrs));) {
      const code = a[2] ?? a[3] ?? '';
      const names = [...code.matchAll(/(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].map((x) => x[1]).filter((n) => !NOT_CALLS.has(n));
      inlineEvents.push({ id: `event:${file}:${line}:${a[1]}`, label: `${a[1].slice(2)} on ${where}`, line, code: code.slice(0, 80), names });
    }
    if (tag === 'form') {
      const action = attrs.match(/\baction\s*=\s*["']([^"']*)["']/i);
      const method = attrs.match(/\bmethod\s*=\s*["']([^"']*)["']/i);
      if (action) forms.push({ id: `event:${file}:${line}:submit`, label: `submit ${where} → ${action[1]}`, line, url: action[1], method: (method?.[1] ?? 'GET').toUpperCase() });
    }
  }
  facts.html = { srcs, inlineEvents, forms };
  return facts;
}
