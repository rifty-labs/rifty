// ADR-0623's check as one ES module program, so each host runs it over the builtins it ships (workbench
// in process, the isolate guest in a sandbox, both browser hosts). `main.mjs` exports `differ`: each Node
// v24.16.0 name whose named import or namespace read differs from the default export's property, or that
// the namespace lacks. Per module: `lacked`, the names its object has no key of; `missing`, those that
// read `undefined`. `threw`: whose read throws.
// The file, not the package: Playwright cannot compile io's root.
import { nodeBuiltinExports } from '../../packages/io/src/generated/node-builtin-exports.ts';

/**
 * Of the loader's list (`runtime-js/src/module-loader/builtin-names.ts`), what the isolate guest's objects
 * alone lack: its test holds each still lacking, the in-process one every other name.
 */
export const ISOLATE_LACKS = {
  crypto:
    'Cipheriv Decipheriv DiffieHellman DiffieHellmanGroup ECDH KeyObject Sign Verify createCipheriv createDecipheriv createDiffieHellman createDiffieHellmanGroup createECDH createPrivateKey createPublicKey createSecretKey createSign createVerify diffieHellman generateKey generateKeyPair generateKeyPairSync generateKeySync getCipherInfo getDiffieHellman hkdf hkdfSync pbkdf2 pbkdf2Sync privateDecrypt privateEncrypt publicDecrypt publicEncrypt scrypt scryptSync sign verify',
  perf_hooks: 'eventLoopUtilization',
  tls: 'convertALPNProtocols getCACertificates getCiphers rootCertificates setDefaultCACertificates',
  url: 'URLPattern',
};
/** Of `names`, those the objects have after all; `lacked`: the program's export. */
export const staleOn = (names: Record<string, string>, lacked: Record<string, string[]>) =>
  Object.entries(names).flatMap(([module, list]) =>
    list
      .split(' ')
      .filter((name) => !lacked[module]?.includes(name))
      .map((name) => `node:${module} ${name}`),
  );

const CHECK = `
// The value a read gives, or a Threw for a read that throws.
class Threw {
  constructor(error) {
    this.what = String(error?.feature ?? error);
  }
}
const read = (get) => {
  try {
    return get();
  } catch (error) {
    return new Threw(error);
  }
};
// The gap a loud function names when called (a loud Proxy makes a new one per read).
const gap = (fn) => {
  try {
    fn();
  } catch (error) {
    if (typeof error?.feature === 'string') return error.feature;
  }
  return undefined;
};
const same = (a, b) => {
  if (Object.is(a, b)) return true;
  if (a instanceof Threw) return b instanceof Threw && a.what === b.what;
  if (typeof a !== 'function' || typeof b !== 'function') return false;
  // Distinct functions only from a loud Proxy: the same named gap.
  const named = gap(a);
  return named !== undefined && named === gap(b);
};
export const differ = [];
export const missing = {};
export const threw = [];
export const lacked = {};
for (const [module, list, m] of modules) {
  const named = m.named();
  const own = new Set(Object.keys(m.def));
  lacked[module] = list.filter((name) => !own.has(name));
  // Node's has it once \`node:crypto\` was loaded; ours at all times.
  const links = new Set([...list, 'default', ...(module === 'constants' ? ['defaultCipherList'] : [])]);
  for (const name of Object.keys(m.ns)) if (!links.has(name)) differ.push(\`node:\${module} \${name} (not Node's)\`);
  for (const [j, name] of list.entries()) {
    // A missing name reads undefined either way: the namespace must still carry it.
    if (!(name in m.ns)) differ.push(\`node:\${module} \${name} (not in ns)\`);
    const property = read(() => m.def[name]);
    if (property === undefined) (missing[module] ??= []).push(name);
    if (property instanceof Threw) threw.push(\`node:\${module} \${name}\`);
    if (!same(read(named[j]), property)) differ.push(\`node:\${module} \${name} (import)\`);
    if (!same(read(() => m.ns[name]), property)) differ.push(\`node:\${module} \${name} (ns)\`);
  }
}
`;

/**
 * The program's files (`main.mjs` + one per module) over `shipped`; a module with no generated row throws.
 * Imported by name, as `builtinModules` lists them: `domain` replaces members of `events` and `process` as
 * it loads, and a namespace made before keeps the old ones, in Node too.
 */
export function nodeBuiltinNamesProgram(shipped: readonly string[]): Record<string, string> {
  // A builtin required only with its scheme is listed with it.
  const modules = shipped.map((id) => id.replace(/^node:/u, '')).toSorted();
  const files: Record<string, string> = {};
  const rows: string[] = [];
  for (const [i, module] of modules.entries()) {
    const names = Object.hasOwn(nodeBuiltinExports, module)
      ? nodeBuiltinExports[module]
      : undefined;
    if (names === undefined) throw new Error(`node:${module} has no generated row`);
    const list = names.split(' ');
    files[`m${i}.mjs`] = [
      `import def, * as ns from 'node:${module}';`,
      `import { ${list.map((name, j) => `${name} as b${j}`).join(', ')} } from 'node:${module}';`,
      'export { def, ns };',
      `export const named = () => [${list.map((_, j) => `() => b${j}`).join(', ')}];`,
    ].join('\n');
    rows.push(`import * as m${i} from './m${i}.mjs';`);
  }
  const table = modules.map((module, i) => {
    const list = JSON.stringify((nodeBuiltinExports[module] as string).split(' '));
    return `  [${JSON.stringify(module)}, ${list}, m${i}],`;
  });
  files['main.mjs'] = [...rows, 'const modules = [', ...table, '];', CHECK].join('\n');
  return files;
}
