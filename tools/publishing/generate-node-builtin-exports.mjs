// Export names of Node's builtins, read from live Node v24.16.0: an absent module links a named import
// by them (ADR-0621), a shipped one too, a name its object lacks reading `undefined` (ADR-0623).
// `--write|--check`.
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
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

/** `Object.keys` of each module's exports: what Node's builtin ESM facade exports beside `default`. */
export async function readExports() {
  if (process.version !== NODE) throw new Error(`node-builtin-exports: run on Node ${NODE}`);
  const rows = [];
  const entries = [];
  // `sqlite`, `sea`, `test`: listed with their only form, `node:<name>`.
  const names = builtinModules
    .map((n) => n.replace(/^node:/u, ''))
    .filter((n) => !n.startsWith('_'));
  for (const name of MODULES) if (!names.includes(name)) throw new Error(`node:${name} not listed`);
  const fresh = await Promise.all(names.map(freshKeys));
  for (const [i, name] of names.entries()) {
    const id = name.replace(/[_/](\w)/gu, (_, c) => c.toUpperCase());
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
  }
  // One export per module: a bundle keeps only the names its modules import (the loader: every
  // module's `Exports`, through `nodeBuiltinExports`).
  return `// Generated by tools/publishing/generate-node-builtin-exports.mjs; do not edit. Node ${NODE}.
// Per module (bar Node's \`_\`-internal ones), \`Object.keys(require('node:<name>'))\` read in a fresh
// process, space-separated: the names a named import links; \`process\`: an \`-e\` ESM program, empty
// env, no IPC.
// Modules a composition may leave out: \`<name>Hidden\`, its other own names, not enumerable in Node;
// \`<name>ReadOnly\`: per name, \`w\` writable, \`r\` read-only, \`f\` read-only and non-configurable.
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
