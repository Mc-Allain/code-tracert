// Walks a project folder and lists the source files to analyse, skipping
// dependencies, build output and anything in the root .gitignore.
import fs from 'node:fs';
import path from 'node:path';

export const SOURCE_EXT = /\.(js|jsx|mjs|cjs|ts|tsx|mts|cts|html?)$/i;
export const CONFIG_FILES = ['package.json', 'tsconfig.json', 'jsconfig.json', 'next.config.js', 'next.config.mjs', 'next.config.ts', 'vite.config.js', 'vite.config.ts'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage', 'bin', 'obj', '.vs', '.idea', '.vscode', '.cache', '.turbo', 'data']);

function gitignoreMatcher(root) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8'); } catch { return () => false; }
  const rules = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const dirOnly = line.endsWith('/');
    line = line.replace(/\/$/, '');
    const anchored = line.includes('/');
    const re = line.replace(/^\//, '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*');
    rules.push({ re: new RegExp(anchored ? `^${re}(/|$)` : `(^|/)${re}(/|$)`), dirOnly });
  }
  return (rel, isDir) => rules.some((r) => (!r.dirOnly || isDir) && r.re.test(rel));
}

export function scanProject(root) {
  const ignored = gitignoreMatcher(root);
  const files = [];
  const walk = (dir, relDir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.') || ignored(rel, true)) continue;
        walk(path.join(dir, e.name), rel);
      } else if (e.isFile() && SOURCE_EXT.test(e.name) && !/\.d\.ts$|\.min\.js$/.test(e.name) && !ignored(rel, false)) {
        const st = fs.statSync(path.join(dir, e.name));
        files.push({ path: rel, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  walk(root, '');
  return files;
}
