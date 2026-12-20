// Export names of the Node builtins a composition may leave out, read from live Node v24.16.0
// (ADR-0621): an absent module links a named import by them. `--write|--check`.
import { readFile, writeFile } from 'node:fs/promises';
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
  'https',
  'sqlite',
  'zlib',
];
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

/**
 * A function's shape for its stand-in (ADR-0621 §2): `[length, flags, name, statics]`, flags 1 =
 * constructor, 2 = the module's member is an accessor (set by the caller), 4 = read-only
 * `prototype`, 8 = async; name `null` = the key;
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
  let flags = (ctor ? 1 : 0) | (types.isAsyncFunction(fn) ? 8 : 0);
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
export function readExports() {
  if (process.version !== NODE) throw new Error(`node-builtin-exports: run on Node ${NODE}`);
  const rows = [];
  const seen = new Map();
  for (const name of MODULES) {
    const exports = process.getBuiltinModule(`node:${name}`);
    // An absent module is an object; a function-valued module would need a callable stand-in.
    if (typeof exports !== 'object' || exports === null)
      throw new Error(`node:${name} exports a ${typeof exports}: absence needs another shape`);
    if (Object.getOwnPropertySymbols(exports).length > 0)
      throw new Error(`node:${name}: a symbol key: absence needs another shape`);
    const keys = Object.keys(exports);
    // Own, not enumerable (zlib's deprecated constants): no `import` links them, a read does.
    const hidden = Object.getOwnPropertyNames(exports).filter((key) => !keys.includes(key));
    if ([...keys, ...hidden].some((key) => /\s/u.test(key)))
      throw new Error(`node:${name}: a name with a space`);
    const id = name.replace(/_(\w)/gu, (_, c) => c.toUpperCase());
    const row = (suffix, list) => {
      const line = `export const ${id}${suffix} = '${list.join(' ')}';`;
      // Biome's layout, so `lint` passes the file as written.
      return line.length <= 100 ? line : `export const ${id}${suffix} =\n  '${list.join(' ')}';`;
    };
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
  // One export per module: a bundle keeps only the names of the modules its entry leaves out.
  return `// Generated by tools/publishing/generate-node-builtin-exports.mjs; do not edit. Node ${NODE}.
// Per module, \`Object.keys(require('node:<name>'))\`, space-separated: the names a named import links;
// \`<name>Hidden\`: its other own names, not enumerable in Node; \`<name>ReadOnly\`: per name, \`w\`
// writable, \`r\` read-only, \`f\` read-only and non-configurable; \`<name>Functions\`: JSON, per name
// up to the last function, 0 (not a function), an earlier name (the same function) or
// \`[length, flags, name, statics]\` (\`absent-builtins.ts\`).
${rows.join('\n')}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (!['--write', '--check'].includes(mode) || process.argv.length !== 3)
    throw new Error('Usage: generate-node-builtin-exports.mjs --write|--check');
  // `node:sqlite` warns once that it is experimental: not ours to print.
  process.removeAllListeners('warning');
  const text = readExports();
  if (mode === '--write') await writeFile(OUT, text);
  else if ((await readFile(OUT, 'utf8').catch(() => '')) !== text)
    throw new Error('node-builtin-exports drift; run pnpm node-builtin-exports:generate');
}
