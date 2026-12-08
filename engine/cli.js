#!/usr/bin/env node
// Command-line access to the engine, printing JSON. This is the interface another
// host (such as mc-dev-hub) can use without loading any of code-tracert's UI.
//
//   node engine/cli.js analyse <folder> [--full]
//   node engine/cli.js entries <folder>
//   node engine/cli.js search  <folder> <text>
//   node engine/cli.js trace   <folder> <node id | search text> [--backward] [--depth N]
//   node engine/cli.js between <folder> <from id> <to id>
//
// Analysis data is kept per project folder in code-tracert's data/projects/ (shared with
// the code-tracert server) unless --db <file> is given.
import { Engine, defaultDbPath } from './index.js';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const bool = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };

const db = flag('--db');
const depth = Number(flag('--depth') ?? 40);
const full = bool('--full');
const backward = bool('--backward');
const [cmd, folder, a, b] = args;

if (!cmd || !folder) {
  console.error('Usage: cli.js <analyse|entries|search|trace|between> <folder> [...]');
  process.exit(2);
}
const engine = new Engine({ root: folder, dbPath: db ?? defaultDbPath(folder) });
const print = (x) => process.stdout.write(JSON.stringify(x, null, 2) + '\n');
const findId = (q) => engine.node(q)?.id ?? engine.search(q)[0]?.id;

try {
  switch (cmd) {
    case 'analyse': case 'analyze': print(engine.analyse({ full })); break;
    case 'entries': engine.lastAnalysis() || engine.analyse(); print(engine.entries()); break;
    case 'search': print(engine.search(a)); break;
    case 'trace': {
      const id = findId(a);
      if (!id) throw new Error(`No node matches "${a}"`);
      print(engine.trace(id, backward ? 'backward' : 'forward', depth));
      break;
    }
    case 'between': print(engine.between(findId(a), findId(b))); break;
    default: throw new Error(`Unknown command: ${cmd}`);
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  engine.close();
}
