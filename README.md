# code-tracert (demo foundation)

*Like tracert, but for codebases.* code-tracert follows a flow through your code from where it starts (a route, a click, a page load) to where it ends (a service, a database call), and back.

This is the first demo of the core analysis: Node + plain HTML. The Avalonia/WebView2 shell, React UI, C#/Roslyn, checkpoints and two-point views come later.

## Run it

```bash
npm install
```
```bash
npm start
```

Open http://127.0.0.1:4790, click **+ Add a project**, choose a folder (try `sample/shop`), and leave **Analyse after adding** ticked.

- **Entry points** (left): startup files, HTML pages, Express routes and events (`addEventListener`, JSX `onClick`, inline `onclick`, form submits).
- **Trace** (middle): **Forward →** shows what a step leads to, **← Backward** shows what leads to it. Double-click any row to trace from it.
- **Between**: select a row, **Set as start**, select another, **Set as end**, then **Trace between** to list every path from one to the other.
- **Code** (right): the selected step's code. **Link at …** shows the line where the link happens.
- Dashed links and a **possible** tag mean the link was matched by name or a partial URL, not proven. **Unresolved** marks calls that can't be linked (for example `fetch()` with a URL built at runtime).

## How it works

```
engine/            headless analysis engine, no UI (also usable by mc-dev-hub)
  scan.js          lists source files; skips node_modules, build output, .gitignore entries
  parse-js.js      one file → "facts" (functions, calls, imports/exports, routes, events, fetches), TypeScript Compiler API
  parse-html.js    one HTML file → script tags, inline scripts, on* handlers, form actions
  graph.js         links all facts into one graph; trace forward/backward, paths between two points
  store.js         SQLite (built-in node:sqlite): per-file fingerprints and facts
  index.js         Engine API: analyse, entries, search, trace, between, source
  cli.js           the same, as JSON on the command line
server/            HTTP API over the engine + the HTML UI (binds to 127.0.0.1 only)
sample/shop/       small Express + HTML + React project to try it on
data/              analysis databases and the project list (git-ignored)
```

**Change-only analysis.** Each file has a fingerprint (size, modified time, content hash). **Analyse** re-parses only added and changed files and drops deleted ones. A file's facts never depend on other files, so an edit never forces its dependents to be re-parsed; linking across files is redone from the stored facts, which takes milliseconds. A change to `package.json`, `tsconfig.json` or a framework config re-parses everything, and so does **Full re-analysis**.

**One analysis per folder.** The database is keyed by the folder path, so the server and the CLI share it.

## Command line

```bash
node engine/cli.js analyse sample/shop
```
```bash
node engine/cli.js entries sample/shop
```
```bash
node engine/cli.js trace sample/shop "POST /api/cart/items"
```

`trace` takes `--backward` and `--depth N`; `between <folder> <from> <to>` lists paths; `search <folder> <text>` finds nodes. All output is JSON.

## Known limits of this demo

- JS/TS is read syntactically (no type checker yet). Imports, exports, `require`, classes, `new X()` instances and object methods are followed; other calls are matched by name and marked **possible**.
- Express only for back-end routes; `router.route(...)` chains aren't detected yet.
- Front-end calls are linked to routes by URL: fixed paths and simple template strings. Anything built at runtime is listed as unresolved.
- Only the root `.gitignore` is read.
