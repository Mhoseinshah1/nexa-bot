#!/usr/bin/env node
// refs.mjs <symbol>... [--tests] [--in <path-part>] [--max <n>] [--json]
//
// Exact references to a function, method, class, type or constant, answered by the
// TypeScript language service that `pnpm typecheck` already uses. A text search for
// `list(` or `run(` returns every other `list`; this returns the callers of THIS one.
//
//   refs.mjs drawPrize                       every production reference, file:line
//   refs.mjs ResellerRequestService.postMessage     one method of one class
//   refs.mjs list --in support-faq           the definition whose path contains the text
//   refs.mjs drawPrize --tests               test files as well
//
// Output: the definition, then one line per reference with its enclosing function.
// A name with several definitions lists them and exits 3: name the class, or use --in.
// Read-only. No index, no cache, no network, no new dependency; nothing to keep fresh.
// Use module-map.sh --who-calls first (instant, text); use this when the name is common,
// when a caller goes through a port or a `Pick<...>`, or before changing a signature.
//
// How it stays affordable: `git grep -lw` picks files mentioning the name or its named
// import/export aliases. TypeScript resolves which of those mentions refer to the symbol.
//
// Limits: TypeScript only (no SQL, templates or strings), apps/miniapp and apps/web are
// searched for shared-package symbols, and a call made by a computed name is invisible.
// Exit: 0 found (also with no references), 2 usage or missing install, 3 ambiguous, 4 unknown.
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const USAGE =
  'usage: refs.mjs <symbol | Class.method>... [--tests] [--in <path-part>] [--max <n>] [--json]';

/** More same-named definitions than this are different things, so no reference is resolved. */
const MAX_RELATED = 8;

function fail(code, message) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

export function parseArgs(argv) {
  const opts = { names: [], tests: false, within: null, max: 40, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tests') opts.tests = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--in') opts.within = argv[++i] ?? '';
    else if (a === '--max') opts.max = Number(argv[++i]);
    else if (a.startsWith('--')) return null;
    else opts.names.push(a);
  }
  const word = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)?$/;
  if (opts.names.length === 0 || !opts.names.every((n) => word.test(n))) return null;
  if (!Number.isInteger(opts.max) || opts.max < 1 || opts.within === '') return null;
  return opts;
}

function filesMentioning(root, globs, names) {
  const patterns = names.flatMap((n) => ['-e', n]);
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-zlwF', '--untracked', ...patterns, '--', ...globs], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    });
  } catch (error) {
    if (error.status !== 1) throw error; // 1 = no match
  }
  return out
    .split('\0')
    .filter((f) => f !== '' && !f.endsWith('.d.ts'))
    .map((f) => path.join(root, f));
}

function recordAliases(ts, file, aliases) {
  const text = ts.sys.readFile(file);
  if (text === undefined) return;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    let clause;
    if (ts.isImportDeclaration(statement)) clause = statement.importClause?.namedBindings;
    if (ts.isExportDeclaration(statement)) clause = statement.exportClause;
    if (!clause || (!ts.isNamedImports(clause) && !ts.isNamedExports(clause))) continue;
    for (const { propertyName, name } of clause.elements) {
      if (!propertyName || propertyName.text === name.text) continue;
      if (!aliases.has(propertyName.text)) aliases.set(propertyName.text, new Set());
      aliases.get(propertyName.text).add(name.text);
    }
  }
}

/** Include alias-only consumers across named re-export chains. */
function candidateFiles(ts, root, names, tests) {
  const globs = ['apps', 'packages', ...(tests ? ['tests'] : [])].flatMap((d) =>
    ['ts', 'tsx', 'mts'].map((x) => `:(glob)${d}/**/*.${x}`),
  );
  const files = new Set();
  const aliases = new Map();
  const known = new Set(names);
  const searched = new Set();
  let pending = [...known];
  while (pending.length > 0) {
    for (const file of filesMentioning(root, globs, pending)) {
      if (files.has(file)) continue;
      files.add(file);
      recordAliases(ts, file, aliases);
    }
    for (const name of pending) searched.add(name);
    // A previously read file can contain the next link in a chain.
    for (const name of known) {
      for (const alias of aliases.get(name) ?? []) known.add(alias);
    }
    pending = [...known].filter((name) => !searched.has(name));
  }
  return [...files];
}

export function createService(ts, root, files) {
  const packages = ['contracts', 'i18n'].filter((p) =>
    existsSync(path.join(root, 'packages', p, 'src/index.ts')),
  );
  const options = {
    allowJs: false,
    noEmit: true,
    strict: true,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
    experimentalDecorators: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    types: [],
    // The SOURCE of the shared packages, so no build is needed and nothing is stale.
    paths: Object.fromEntries(
      packages.map((p) => [`@nexa/${p}`, [path.join(root, 'packages', p, 'src/index.ts')]]),
    ),
  };
  const snapshots = new Map();
  const host = {
    getScriptFileNames: () => files,
    getScriptVersion: () => '1',
    getScriptSnapshot(f) {
      if (!snapshots.has(f)) {
        const text = ts.sys.readFile(f);
        snapshots.set(f, text === undefined ? undefined : ts.ScriptSnapshot.fromString(text));
      }
      return snapshots.get(f);
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    realpath: ts.sys.realpath,
  };
  return ts.createLanguageService(host);
}

function definitionsIn(ts, sf, owner, name) {
  const found = [];
  const add = (node, label) =>
    found.push({ file: sf.fileName, pos: node.name.getStart(sf), label });
  const visit = (node, top) => {
    if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      const own = node.name?.text;
      if (top && owner === null && own === name) add(node, own);
      if (owner === null || owner === own) {
        for (const m of node.members) {
          if (m.name && ts.isIdentifier(m.name) && m.name.text === name) add(m, `${own}.${name}`);
        }
      }
      return;
    }
    if (owner !== null) return;
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node)) &&
      node.name?.text === name
    ) {
      // One entry per overloaded function: the signatures share a symbol.
      if (!found.some((d) => d.label === name)) add(node, name);
    } else if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name) add(d, name);
      }
    }
  };
  sf.forEachChild((n) => visit(n, true));
  return found;
}

function enclosing(ts, sf, pos) {
  let best = null;
  const visit = (node) => {
    if (pos < node.pos || pos >= node.end) return;
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isClassDeclaration(node)) &&
      node.name
    ) {
      const text = node.name.getText(sf);
      best = best !== null && ts.isMethodDeclaration(node) ? `${best}.${text}` : text;
    } else if (best === null && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      best = node.name.text;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return best;
}

/** The name of another declaration of the same port member: an implementation, not a use. */
function isDeclarationName(ts, sf, pos) {
  let node = sf;
  for (;;) {
    let next = null;
    node.forEachChild((c) => {
      if (next === null && pos >= c.getStart(sf) && pos < c.end) next = c;
    });
    if (next === null) break;
    node = next;
  }
  const p = node.parent;
  return (
    p !== undefined &&
    p.name === node &&
    (ts.isMethodDeclaration(p) ||
      ts.isMethodSignature(p) ||
      ts.isPropertySignature(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isFunctionDeclaration(p))
  );
}

function inImport(ts, sf, pos) {
  for (const s of sf.statements) {
    if (pos >= s.pos && pos < s.end) return ts.isImportDeclaration(s) || ts.isExportDeclaration(s);
  }
  return false;
}

/** @returns {{status:'found'|'ambiguous'|'unknown', definitions:object[], references:object[]}} */
export function findReferences(
  ts,
  service,
  root,
  files,
  query,
  { within = null, tests = false } = {},
) {
  const [a, b] = query.split('.');
  const owner = b === undefined ? null : a;
  const name = b ?? a;
  const program = service.getProgram();
  const rel = (f) => path.relative(root, f);
  const lineOf = (f, pos) => {
    const sf = program.getSourceFile(f);
    return sf.getLineAndCharacterOfPosition(pos).line + 1;
  };
  let defs = [];
  for (const f of files) {
    if (rel(f).startsWith('tests/')) continue;
    if (within !== null && !rel(f).includes(within)) continue;
    const sf = program.getSourceFile(f);
    if (sf) defs.push(...definitionsIn(ts, sf, owner, name));
  }
  defs = defs.map((d) => ({ ...d, at: `${rel(d.file)}:${lineOf(d.file, d.pos)}` }));
  if (defs.length === 0) return { status: 'unknown', definitions: [], references: [] };

  // A port, its implementation and a test double or two share a name; dozens do not.
  if (defs.length > MAX_RELATED) return { status: 'ambiguous', definitions: defs, references: [] };

  const seen = new Map();
  const defined = new Set();
  const collect = (def) => {
    const groups = service.findReferences(def.file, def.pos) ?? [];
    const spans = groups.flatMap((g) => g.references);
    for (const r of spans) {
      const sf = program.getSourceFile(r.fileName);
      if (!sf || rel(r.fileName).startsWith('..') || r.fileName.includes('/node_modules/'))
        continue;
      const at = `${rel(r.fileName)}:${lineOf(r.fileName, r.textSpan.start)}`;
      if (r.isDefinition || isDeclarationName(ts, sf, r.textSpan.start)) {
        defined.add(at);
        continue;
      }
      if (!tests && rel(r.fileName).startsWith('tests/')) continue;
      if (inImport(ts, sf, r.textSpan.start)) continue;
      seen.set(at, { at, within: enclosing(ts, sf, r.textSpan.start) });
    }
  };
  collect(defs[0]);
  // A port method and its implementation are one symbol to the language service. Anything
  // the first definition did not already reach is a different thing with the same name.
  const others = defs.slice(1).filter((d) => !defined.has(d.at) && !seen.has(d.at));
  if (others.length > 0) return { status: 'ambiguous', definitions: defs, references: [] };
  for (const d of defs) defined.add(d.at);
  const order = (x, y) => (x.at < y.at ? -1 : 1);
  const known = new Set(defs.map((d) => d.at));
  const related = [...defined].filter(
    (at) => !known.has(at) && (tests || !at.startsWith('tests/')),
  );
  return {
    status: 'found',
    definitions: defs,
    related: related.sort(),
    references: [...seen.values()].sort(order),
  };
}

function print(query, result, max) {
  const lines = [];
  if (result.status === 'unknown') {
    lines.push(`${query}: no TypeScript definition found (try trace.sh)`);
  } else if (result.status === 'ambiguous') {
    lines.push(`${query}: ${result.definitions.length} definitions; name the class or add --in:`);
    for (const d of result.definitions.slice(0, max)) lines.push(`  ${d.label}  ${d.at}`);
    const more = result.definitions.length - max;
    if (more > 0) lines.push(`  ... ${more} more`);
  } else {
    lines.push(`${query}: ${result.references.length} references`);
    for (const d of result.definitions) lines.push(`  defined ${d.at}`);
    if (result.related.length > 0) {
      const shown = result.related.slice(0, 6).join(', ');
      const hidden = result.related.length - 6;
      lines.push(`  same member declared at ${shown}${hidden > 0 ? `, ... ${hidden} more` : ''}`);
    }
    for (const r of result.references.slice(0, max)) {
      lines.push(`  ${r.at}${r.within ? `  in ${r.within}` : ''}`);
    }
    const more = result.references.length - max;
    if (more > 0) lines.push(`  ... ${more} more (raise --max)`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts === null) fail(2, USAGE);
  const root =
    process.env.REFS_ROOT ??
    execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  let ts;
  try {
    ts = createRequire(path.join(root, 'package.json'))('typescript');
  } catch {
    fail(2, 'refs: typescript is not installed here (pnpm install --frozen-lockfile)');
  }
  const words = opts.names.map((n) => n.split('.').pop());
  const files = candidateFiles(ts, root, words, opts.tests);
  const service = createService(ts, root, files);
  let code = 0;
  const all = [];
  for (const q of opts.names) {
    const result = findReferences(ts, service, root, files, q, opts);
    if (result.status === 'ambiguous') code = Math.max(code, 3);
    if (result.status === 'unknown') code = 4;
    if (opts.json)
      all.push({
        query: q,
        ...result,
        definitions: result.definitions.map((d) => ({ label: d.label, at: d.at })),
      });
    else print(q, result, opts.max);
  }
  if (opts.json) process.stdout.write(`${JSON.stringify(all)}\n`);
  process.exit(code);
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url).pathname)
)
  main();
