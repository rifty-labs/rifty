import type { ParityCase } from '../../src/types.ts';

// `require('module')` is Node's `Module` function. Node members rifty does not implement stay
// absent, as on main (compat modules.md "node:module"): a package detecting one by presence keeps
// its fallback. This list pins them.
const ABSENT = [
  'globalPaths',
  '_resolveLookupPaths',
  '_initPaths',
  '_preloadModules',
  'findSourceMap',
  'getSourceMapsSupport',
  '_pathCache',
  '_debug',
  '_findPath',
  'runMain',
  'findPackageJSON',
  'stripTypeScriptTypes',
  'SourceMap',
  'setSourceMapsSupport',
  '_readPackage',
  '_stat',
];

const PROTO_ABSENT = ['load', 'isPreloading'];

const c: ParityCase = {
  code: `
    const M = require('node:module');
    const shape = (o) => Object.getOwnPropertyNames(o).sort().map((k) => {
      const d = Object.getOwnPropertyDescriptor(o, k);
      const kind = 'value' in d
        ? (Array.isArray(d.value) ? 'array' : d.value === null ? 'null' : typeof d.value)
        : 'accessor' + (d.get ? 'G' : '') + (d.set ? 'S' : '');
      return k + ' ' + kind + ' ' + (d.enumerable ? 'e' : '-') + (d.writable ? 'w' : '-') + (d.configurable ? 'c' : '-');
    });
    const lengths = {};
    for (const k of Object.keys(M)) if (typeof M[k] === 'function') lengths[k] = M[k].length;
    console.log(JSON.stringify({
      typeof: typeof M, self: M === M.Module, name: M.name, length: M.length,
      keys: Object.keys(M), statics: shape(M), lengths,
      proto: shape(M.prototype), protoKeys: Object.keys(M.prototype), names: [M._load.name, M._resolveFilename.name, M._nodeModulePaths.name, M.prototype.require.name, M.prototype._compile.name], protoLengths: ['require', '_compile'].map((k) => M.prototype[k].length),
      protoParent: Object.getPrototypeOf(M.prototype) === Object.prototype,
      instanceOf: module instanceof M, ctor: module.constructor === M,
      moduleRequire: module.require === M.prototype.require,
      extensions: M._extensions === require.extensions, cache: M._cache === require.cache,
      wrap: M.wrap('X'), wrapper: M.wrapper,
      builtins: [M.builtinModules.includes('fs'), Array.isArray(M.builtinModules), Object.keys(M.builtinModules).length === M.builtinModules.length, M.builtinModules.length > 40],
      constructible: Object.keys(M).filter((k) => typeof M[k] === 'function' && 'prototype' in M[k]),
      newRequire: typeof new M.createRequire(__filename),
      // Last: freezes the list.
      frozen: [Object.isFrozen(Object.freeze(Object.freeze(M.builtinModules))), M.builtinModules.includes('fs'), Object.keys(M.builtinModules).length === M.builtinModules.length],
    }));
  `,
  nodeDeclared: (stdout) => {
    const out = JSON.parse(stdout);
    const kept = (k: string) => !ABSENT.some((name) => k === name || k.startsWith(`${name} `));
    out.keys = out.keys.filter(kept);
    out.statics = out.statics.filter(kept);
    out.constructible = out.constructible.filter(kept);
    for (const name of ABSENT) delete out.lengths[name];
    out.protoKeys = out.protoKeys.filter((k: string) => !PROTO_ABSENT.includes(k));
    out.proto = out.proto.filter(
      (k: string) => !PROTO_ABSENT.some((name) => k.startsWith(`${name} `)),
    );
    return `${JSON.stringify(out)}\n`;
  },
};

export default c;
