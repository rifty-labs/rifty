// Export names of Node's builtins, read from live Node v24.16.0: an absent module links a named import
// by them (ADR-0621), a shipped one too, a name its object lacks reading `undefined` (ADR-0623).
// `--write|--check`.
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import { NODE } from './node-sources.mjs';

/** The modules of every builtin group a worker entry may leave out (`absent-builtins.ts`). */
export const MODULES = [
  'child_process',
  'worker_threads',
  'vm',
  'wasi',
  'net',
  'http',
  '_http_common',
  'https',
  'sqlite',
  'zlib',
  'readline',
  'readline/promises',
  'stream/web',
];
/**
 * Globals a composition may leave out, by capability: the ones its part installs, in its order
 * (`fetch`: runtime-js `fetch/install.ts` `nodeFetch`; `fetch-globals.test.ts` holds them equal).
 * Every one a function in Node, so a stand-in (`fetchAbsent`, ADR-0621 §2 applied to globals).
 */
export const GLOBALS = { fetch: ['Request', 'Response', 'Headers', 'FormData', 'fetch'] };
/**
 * Functions a capability's absence refuses where the module or global holding them stays, by path
 * (`node:<module>.` or `globalThis.`): `webStreams`, `toWeb`/`fromWeb` of `node:stream`'s classes and
 * Blob's `stream` (ADR-0621 amendment 2026-12-26). Each a function by data in Node.
 */
export const MEMBERS = {
  webStreams: [
    ...['Readable', 'Writable', 'Duplex'].flatMap((c) =>
      ['fromWeb', 'toWeb'].map((m) => `node:stream.${c}.${m}`),
    ),
    'globalThis.Blob.prototype.stream',
  ],
};
/**
 * Functions of those modules and globals whose call gives a promise in Node, a failure past its
 * argument checks as its rejection, not being async, so their shape cannot tell: flag 16, the
 * stand-in rejects (goal I5, ADR-0621). Read from Node's docs and `lib/` (natives: docs).
 */
export const PROMISE_FUNCTIONS = [
  'node:child_process.exec[Symbol(nodejs.util.promisify.custom)]',
  'node:child_process.execFile[Symbol(nodejs.util.promisify.custom)]',
  'node:vm.measureMemory',
  'node:sqlite.backup',
  // WebIDL promise-returning; Node's delegates, its text names no promise.
  'globalThis.fetch',
];
/**
 * Read and found to give none: natives (no source to read), each a constructor whose call throws
 * or returning a port. A function that is native or whose source names a promise, listed in
 * neither, fails the generator; so does a listed one it no longer meets: Node changed, read it.
 */
const NO_PROMISE_FUNCTIONS = [
  'node:worker_threads.MessagePort',
  'node:worker_threads.MessageChannel',
  'node:worker_threads.moveMessagePortToContext',
  'node:sqlite.DatabaseSync',
  'node:sqlite.StatementSync',
  'node:sqlite.Session',
  'node:_http_common.HTTPParser',
];
/** A module's keys, each in a fresh child: loading one builtin adds keys to another (`node:crypto`
 * adds `defaultCipherList` to `node:constants`), so this process' own reads follow import order.
 * `process`'s also follow how Node was started (IPC `send`, `--no-warnings` `noProcessWarnings`, a
 * CJS entry `mainModule`): an `-e` ESM program, empty env, no IPC; less `_eval`, `-e`'s own. */
const freshKeys = (name) =>
  new Promise((resolve, reject) => {
    const m = name === 'process' ? 'process' : `process.getBuiltinModule('node:${name}')`;
    const code = `process.stdout.write(JSON.stringify(Object.keys(${m})))`;
    // stderr (`node:sqlite`'s experimental warning, `punycode`'s deprecation) is not read.
    execFile(process.execPath, ['--input-type=module', '-e', code], { env: {} }, (error, out) => {
      if (error) return reject(error);
      const keys = JSON.parse(out).filter((key) => !(name === 'process' && key === '_eval'));
      // Rows are space-joined in single quotes.
      const bad = keys.find((key) => /[\s'\\]/u.test(key));
      if (bad === undefined) resolve(keys);
      else reject(new Error(`node:${name}: name ${JSON.stringify(bad)} cannot be written`));
    });
  });
const OUT = fileURLToPath(
  new URL('../../packages/io/src/generated/node-builtin-exports.ts', import.meta.url),
);

/** Has `[[Construct]]`, without calling it: `Reflect.construct` checks `newTarget` first. */
function isConstructor(fn) {
  try {
    Reflect.construct(class {}, [], fn);
    return true;
  } catch {
    return false;
  }
}

/** Listed paths met by this run: each must be. */
const listed = new Set();
/** 16 (32 too: its promise has `child`) if the call gives a promise, not async (`PROMISE_FUNCTIONS`), else 0. */
function promiseFlag(fn, path) {
  const promise = PROMISE_FUNCTIONS.includes(path);
  if (promise || NO_PROMISE_FUNCTIONS.includes(path)) {
    listed.add(path);
    if (promise && types.isAsyncFunction(fn)) throw new Error(`${path}: async, not listed`);
    // 32: Node's promise carries `child` (`lib/child_process.js` `customPromiseExecFunction`).
    const child = /\bpromise\.child\s*=/u.test(Function.prototype.toString.call(fn));
    return promise ? 16 | (child ? 32 : 0) : 0;
  }
  const text = Function.prototype.toString.call(fn);
  if (types.isAsyncFunction(fn) || /^class\b/u.test(text)) return 0;
  if (/\{\s*\[native code\]\s*\}$/u.test(text) || /promise/iu.test(text))
    throw new Error(`${path}: does its call give a promise? List it, PROMISE_FUNCTIONS or not`);
  return 0;
}

/**
 * A function's shape for its stand-in (ADR-0621 §2): `[length, flags, name, statics]`, flags 1 =
 * constructor, 2 = the module's member is an accessor (set by the caller), 4 = read-only
 * `prototype`, 8 = async, 16 = returns a promise (`PROMISE_FUNCTIONS`), 32 = the promise carries
 * Node's `child`; name `null` = the key;
 * statics = its own keys after `length`/`name` in order, each `[key, attrs, value]`, attrs 1
 * writable, 2 enumerable, 4 configurable, value 0 (not a function) or a shape. `seen`: functions
 * met so far; a second meeting other than a module-level alias needs another shape.
 */
function shapeOf(fn, path, key, seen) {
  if (seen.has(fn)) throw new Error(`${path}: also ${seen.get(fn)}: absence needs another shape`);
  seen.set(fn, path);
  const keys = Reflect.ownKeys(fn);
  for (const [i, own] of ['length', 'name'].entries()) {
    const d = Object.getOwnPropertyDescriptor(fn, own);
    if (keys[i] !== own || d.writable || d.enumerable || !d.configurable)
      throw new Error(`${path}.${own}: not a standard own ${own}: absence needs another shape`);
  }
  const ctor = isConstructor(fn);
  // A stand-in has an own `prototype` only by its statics: Node's must follow `[[Construct]]`.
  if (keys.includes('prototype') !== ctor)
    throw new Error(
      `${path}: prototype without [[Construct]] or back: absence needs another shape`,
    );
  if (!/^[\w$]*$/u.test(fn.name)) throw new Error(`${path}: name ${fn.name}: another shape`);
  const statics = keys.slice(2).map((own) => {
    const id = typeof own === 'symbol' ? Symbol.keyFor(own) : own;
    if (id === undefined || !/^[\w$.]+$/u.test(id))
      throw new Error(`${path}: key ${String(own)}: absence needs another shape`);
    const d = Object.getOwnPropertyDescriptor(fn, own);
    const attrs =
      (d.writable || !('value' in d) ? 1 : 0) | (d.enumerable ? 2 : 0) | (d.configurable ? 4 : 0);
    const name = typeof own === 'symbol' ? `@@${id}` : id;
    const sub = typeof own === 'symbol' ? `${path}[${String(own)}]` : `${path}.${own}`;
    if (!('value' in d)) {
      if (typeof fn[own] === 'function')
        throw new Error(`${sub}: a function by accessor: another shape`);
      return [name, attrs, 0];
    }
    return [name, attrs, typeof d.value === 'function' ? shapeOf(d.value, sub, own, seen) : 0];
  });
  // Short form: a `prototype` right after `name` (Node's own, not enumerable or configurable) is
  // flag 1 alone, 1 | 4 if read-only (a class); natives list it after `arguments`, `caller`.
  let flags = (ctor ? 1 : 0) | (types.isAsyncFunction(fn) ? 8 : 0) | promiseFlag(fn, path);
  if (keys[2] === 'prototype') {
    const [, attrs] = statics.shift();
    if (attrs & 6) throw new Error(`${path}.prototype: enumerable or configurable: another shape`);
    flags |= attrs & 1 ? 0 : 4;
  }
  const shape = [fn.length, flags, fn.name === key ? null : fn.name, statics];
  // Trailing defaults dropped: no statics, then a name equal to the key.
  if (statics.length === 0) shape.pop();
  if (shape.length === 3 && shape[2] === null) shape.pop();
  return shape;
}

/** `Object.keys` of each module's exports: what Node's builtin ESM facade exports beside `default`. */
export async function readExports() {
  if (process.version !== NODE) throw new Error(`node-builtin-exports: run on Node ${NODE}`);
  const rows = [];
  const entries = [];
  const seen = new Map();
  // `sqlite`, `sea`, `test`: listed with their only form, `node:<name>`.
  const names = builtinModules
    .map((n) => n.replace(/^node:/u, ''))
    .filter((n) => !n.startsWith('_') || MODULES.includes(n));
  for (const name of MODULES) if (!names.includes(name)) throw new Error(`node:${name} not listed`);
  const fresh = await Promise.all(names.map(freshKeys));
  for (const [i, name] of names.entries()) {
    const id = name.replace(/^_/u, '').replace(/[_/](\w)/gu, (_, c) => c.toUpperCase());
    entries.push(`  ${/^\w+$/u.test(name) ? name : `'${name}'`}: ${id}Exports,`);
    const row = (suffix, list) => {
      const line = `export const ${id}${suffix} = '${list.join(' ')}';`;
      // Biome's layout, so `lint` passes the file as written.
      return line.length <= 100 ? line : `export const ${id}${suffix} =\n  '${list.join(' ')}';`;
    };
    const keys = fresh[i];
    if (!MODULES.includes(name)) {
      rows.push(row('Exports', keys));
      continue;
    }
    // Loaded here only: a module the parent loads can change another's keys (`defaultCipherList`).
    const exports = process.getBuiltinModule(`node:${name}`);
    // An absent module is an object; a function-valued module would need a callable stand-in.
    if (typeof exports !== 'object' || exports === null)
      throw new Error(`node:${name} exports a ${typeof exports}: absence needs another shape`);
    if (Object.getOwnPropertySymbols(exports).length > 0)
      throw new Error(`node:${name}: a symbol key: absence needs another shape`);
    if (Object.keys(exports).join(' ') !== keys.join(' '))
      throw new Error(
        `node:${name}: keys differ from a fresh process (import order, NODE_OPTIONS)`,
      );
    // Own, not enumerable (zlib's deprecated constants): no `import` links them, a read does.
    const hidden = Object.getOwnPropertyNames(exports).filter((key) => !keys.includes(key));
    const bad = hidden.find((key) => /[\s'\\]/u.test(key));
    if (bad !== undefined)
      throw new Error(`node:${name}: name ${JSON.stringify(bad)} cannot be written`);
    rows.push(row('Exports', keys));
    if (hidden.length > 0) rows.push(row('Hidden', hidden));
    // Per data name, exports then hidden: `w` writable, `r` read-only, `f` read-only and
    // non-configurable. Node's accessors (http's) count as `w`, as before.
    const flags = [...keys, ...hidden].map((key) => {
      const d = Object.getOwnPropertyDescriptor(exports, key);
      if (!d.configurable && (!('value' in d) || d.writable))
        throw new Error(`node:${name}.${key}: non-configurable, not read-only data: another shape`);
      if (!('value' in d) || d.writable) return 'w';
      return d.configurable ? 'r' : 'f';
    });
    if (flags.some((flag) => flag !== 'w')) rows.push(row('ReadOnly', [flags.join('')]));
    // Per name, as `flags`, up to the last function: 0 not a function (its read throws), a name:
    // the same function as that earlier name, else its shape. Read after the flags: a read of
    // Node's lazy accessor loads its module.
    const aliases = new Map();
    const functions = [...keys, ...hidden].map((key) => {
      const d = Object.getOwnPropertyDescriptor(exports, key);
      const value = 'value' in d ? d.value : exports[key];
      if (typeof value !== 'function') return 0;
      if (aliases.has(value)) return aliases.get(value);
      aliases.set(value, key);
      const shape = shapeOf(value, `node:${name}.${key}`, key, seen);
      if (!('value' in d)) {
        // A stand-in's accessor is a getter only, as Node's lazy ones.
        if (d.set) throw new Error(`node:${name}.${key}: a function by accessor with a setter`);
        shape[1] |= 2;
      }
      return shape;
    });
    while (functions.at(-1) === 0) functions.pop();
    const json = JSON.stringify(functions);
    if (/['\\]/u.test(json)) throw new Error(`node:${name}: a quote in a shape`);
    if (functions.length > 0) rows.push(row('Functions', [json]));
  }
  for (const [capability, names] of Object.entries(GLOBALS)) {
    const shapes = names.map((key) => {
      const d = Object.getOwnPropertyDescriptor(globalThis, key);
      if (!d || !('value' in d) || typeof d.value !== 'function')
        throw new Error(`globalThis.${key}: not a function by data: absence needs another shape`);
      return shapeOf(d.value, `globalThis.${key}`, key, seen);
    });
    const json = JSON.stringify(shapes);
    if (/['\\]/u.test(json)) throw new Error(`${capability} globals: a quote in a shape`);
    for (const [suffix, text] of [
      ['Globals', names.join(' ')],
      ['GlobalsFunctions', json],
    ]) {
      const line = `export const ${capability}${suffix} = '${text}';`;
      rows.push(line.length <= 100 ? line : `export const ${capability}${suffix} =\n  '${text}';`);
    }
  }
  for (const [capability, paths] of Object.entries(MEMBERS)) {
    const shapes = paths.map((path) => {
      const [root, ...keys] = path.split('.');
      const key = keys.pop();
      const owner = keys.reduce(
        (at, own) => at[own],
        root === 'globalThis' ? globalThis : process.getBuiltinModule(root),
      );
      const d = Object.getOwnPropertyDescriptor(owner, key);
      if (!d || !('value' in d) || typeof d.value !== 'function')
        throw new Error(`${path}: not a function by data: absence needs another shape`);
      return shapeOf(d.value, path, key, seen);
    });
    const json = JSON.stringify(shapes);
    if (/['\\]/u.test(json)) throw new Error(`${capability} members: a quote in a shape`);
    // The feature each refuses: its path without the module's `node:` or `globalThis.`.
    const names = paths.map((path) => path.replace(/^node:|^globalThis\./u, ''));
    for (const [suffix, text] of [
      ['Members', names.join(' ')],
      ['MembersFunctions', json],
    ]) {
      const line = `export const ${capability}${suffix} = '${text}';`;
      rows.push(line.length <= 100 ? line : `export const ${capability}${suffix} =\n  '${text}';`);
    }
  }
  const unmet = [...PROMISE_FUNCTIONS, ...NO_PROMISE_FUNCTIONS].filter((path) => !listed.has(path));
  if (unmet.length > 0) throw new Error(`not met, Node changed: ${unmet.join(', ')}`);
  // One export per module: a bundle keeps only the names its modules import (the loader: every
  // module's `Exports`, through `nodeBuiltinExports`).
  return `// Generated by tools/publishing/generate-node-builtin-exports.mjs; do not edit. Node ${NODE}.
// Per module (bar Node's \`_\`-internal ones), \`Object.keys(require('node:<name>'))\` read in a fresh
// process, space-separated: the names a named import links; \`process\`: an \`-e\` ESM program, empty
// env, no IPC.
// Modules a composition may leave out: \`<name>Hidden\`, its other own names, not enumerable in Node;
// \`<name>ReadOnly\`: per name, \`w\` writable, \`r\` read-only, \`f\` read-only and non-configurable;
// \`<name>Functions\`: JSON, per name up to the last function, 0 (not a function), an earlier name
// (the same function) or \`[length, flags, name, statics]\` (\`absent-builtins.ts\`).
// Globals a composition may leave out: \`<capability>Globals\`, their names;
// \`<capability>GlobalsFunctions\`, each one's shape, as above. Functions its absence refuses where
// their owner stays: \`<capability>Members\`, their paths; \`<capability>MembersFunctions\`, as above.
${rows.join('\n')}

/** Per builtin, \`node:\` dropped: its \`<name>Exports\` (ADR-0623: each links). */
export const nodeBuiltinExports: Readonly<Record<string, string>> = {
${entries.join('\n')}
};
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (!['--write', '--check'].includes(mode) || process.argv.length !== 3)
    throw new Error('Usage: generate-node-builtin-exports.mjs --write|--check');
  // Names differ per OS (`node:constants`' signals and flags, `process.getuid`): linux's, the OS of
  // CI's static stage (rifty's constants and process are POSIX).
  if (process.platform !== 'linux') {
    if (mode === '--write') throw new Error('node-builtin-exports: write on linux');
    console.log(`node-builtin-exports: linux's names, not checked on ${process.platform}`);
    process.exit(0);
  }
  // `node:sqlite`, `wasi` warn once in the parent (experimental): not ours to print.
  process.removeAllListeners('warning');
  const text = await readExports();
  if (mode === '--write') await writeFile(OUT, text);
  else if ((await readFile(OUT, 'utf8').catch(() => '')) !== text)
    throw new Error('node-builtin-exports drift; run pnpm node-builtin-exports:generate');
}
