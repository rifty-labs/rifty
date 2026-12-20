// A Node module the composition left out (ADR-0621): every way of importing it succeeds; a function
// member reads as its stand-in, the same by every way in; every use throws `NotImplementedError`
// naming the module, the member and the capability to add. This realm
// carries runtime-js's groups, not `net` or `sqlite`: their absence groups stand in.
import { NotImplementedError, netAbsent, registerBuiltins, sqliteAbsent } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { ensureRuntimeJsBuiltinsRegistered } from '../builtins/index.ts';
import moduleModule, { builtinModules, isBuiltin } from '../builtins/module.ts';
import { createModuleLoader } from './loader.ts';

ensureRuntimeJsBuiltinsRegistered();
registerBuiltins([netAbsent, sqliteAbsent]);

const FROM = '/work/main.js';
/** Node v24.16.0: `Object.keys(require('node:http'))`. */
const HTTP_NAMES =
  '_connectionListener METHODS STATUS_CODES Agent ClientRequest IncomingMessage OutgoingMessage Server ServerResponse createServer validateHeaderName validateHeaderValue get request setMaxIdleHTTPParsers setGlobalProxyFromEnv maxHeaderSize globalAgent WebSocket CloseEvent MessageEvent'.split(
    ' ',
  );

function loaderWith(files: Record<string, string> = {}) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}', ...files });
  return createModuleLoader(vfs, { cwd: '/work' });
}

function absentUse(member: string, capability = 'net') {
  const module = member.slice(0, member.indexOf('.'));
  return expect.objectContaining({
    name: 'NotImplementedError',
    feature: member,
    message: `Not implemented: ${member} (node:${module} is not in this sandbox: add the '${capability}' capability)`,
  });
}

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('did not throw');
}

describe('require of an absent module', () => {
  it('returns one object for both spellings, with Node’s export names', () => {
    const loader = loaderWith();
    const http = loader.require('http', FROM) as object;
    expect(loader.require('node:http', FROM)).toBe(http);
    expect(typeof http).toBe('object');
    expect(Object.getPrototypeOf(http)).toBe(Object.prototype);
    expect(Object.keys(http)).toEqual(HTTP_NAMES);
  });

  it('throws by name on a call, new, a data member read, a write and destructuring', () => {
    const http = loaderWith().require('node:http', FROM) as Record<string, () => unknown>;
    for (const [member, use] of [
      ['http.createServer', () => http.createServer?.()],
      ['http.Agent', () => new (http.Agent as unknown as new () => unknown)()],
      ['http.STATUS_CODES', () => http.STATUS_CODES],
      ['http.maxHeaderSize', () => http.maxHeaderSize],
      [
        'http.globalAgent',
        () => {
          (http as Record<string, unknown>).globalAgent = {};
        },
      ],
      [
        'http.METHODS',
        () => {
          const { ...copy } = http;
          return copy;
        },
      ],
    ] as const) {
      const error = thrown(use);
      expect(error).toBeInstanceOf(NotImplementedError);
      expect(error).toEqual(absentUse(member));
    }
  });

  it('answers a name Node does not export as Node does', () => {
    const http = loaderWith().require('node:http', FROM) as Record<string, unknown>;
    expect(http.notANodeExport).toBeUndefined();
    expect('createServer' in http).toBe(true);
  });
});

describe('import of an absent module', () => {
  const files = {
    '/work/named.mjs': `
import { STATUS_CODES, createServer, get } from 'node:http';
export const call = () => createServer();
export const read = () => STATUS_CODES;
export const later = () => get;`,
    '/work/default.mjs': `
import http from 'node:http';
export { http };
export const call = () => http.get('http://x/');`,
    '/work/star.mjs': `
import * as ns from 'node:https';
export { ns };`,
    '/work/reexport.mjs': `export { request as req } from 'node:http';`,
    '/work/star-reexport.mjs': `export * from 'node:http';`,
    '/work/nested.mjs': `
import { constants } from 'node:sqlite';
export const read = () => constants.SQLITE_CHANGESET_OMIT;`,
    '/work/dynamic.mjs': `export const load = () => import('node:net');`,
  };

  it('links named imports by Node’s names; a use throws, not the link', async () => {
    const loader = loaderWith(files);
    const named = (await loader.import('./named.mjs', FROM)) as Record<string, () => unknown>;
    expect(() => named.call?.()).toThrow(NotImplementedError);
    expect(thrown(() => named.call?.())).toEqual(absentUse('http.createServer'));
    expect(thrown(() => named.read?.())).toEqual(absentUse('http.STATUS_CODES'));
    // A function member links and reads as the one `require` gives.
    expect(named.later?.()).toBe(
      (loader.require('node:http', FROM) as Record<string, unknown>).get,
    );
  });

  it('default, namespace, re-export, nested object and import()', async () => {
    const loader = loaderWith(files);
    const http = loader.require('node:http', FROM);
    const dflt = (await loader.import('./default.mjs', FROM)) as Record<string, () => unknown>;
    expect(dflt.http).toBe(http);
    expect(thrown(() => dflt.call?.())).toEqual(absentUse('http.get'));

    const star = (await loader.import('./star.mjs', FROM)) as { ns: Record<string, unknown> };
    expect(Object.keys(star.ns).sort()).toEqual(
      ['Agent', 'Server', 'createServer', 'default', 'get', 'globalAgent', 'request'].sort(),
    );
    expect(star.ns.request).toBe(
      (loader.require('https', FROM) as Record<string, unknown>).request,
    );
    expect(thrown(() => star.ns.globalAgent)).toEqual(absentUse('https.globalAgent'));

    const re = (await loader.import('./reexport.mjs', FROM)) as Record<string, unknown>;
    expect(re.req).toBe((http as Record<string, unknown>).request);
    const starRe = (await loader.import('./star-reexport.mjs', FROM)) as Record<string, unknown>;
    expect(Object.keys(starRe)).toEqual([...HTTP_NAMES].sort());
    expect(thrown(() => starRe.METHODS)).toEqual(absentUse('http.METHODS'));

    const nested = (await loader.import('./nested.mjs', FROM)) as Record<string, () => unknown>;
    expect(thrown(() => nested.read?.())).toEqual(absentUse('sqlite.constants', 'sqlite'));

    const dynamic = (await loader.import('./dynamic.mjs', FROM)) as {
      load: () => Promise<Record<string, unknown>>;
    };
    const net = await dynamic.load();
    expect(net.default).toBe(loader.require('net', FROM));
    expect(thrown(() => (net.connect as () => unknown)())).toEqual(absentUse('net.connect'));
  });

  it('a data binding read at evaluation is a use: the module fails by name', async () => {
    const loader = loaderWith({
      '/work/eager.mjs': `import { STATUS_CODES } from 'node:http'; export const bound = typeof STATUS_CODES;`,
      '/work/lazy.mjs': `import { get } from 'node:http'; export const bound = typeof get;`,
    });
    await expect(loader.import('./eager.mjs', FROM)).rejects.toEqual(
      absentUse('http.STATUS_CODES'),
    );
    // A function binding is a read, not a use (Vite's `promisify(gzip)` at load).
    expect(await loader.import('./lazy.mjs', FROM)).toMatchObject({ bound: 'function' });
  });

  it('a re-export through a file CJS getter (tsc’s emit) throws on use, never undefined', async () => {
    // Node with the module composed: \`STATUS_CODES\` is an object. A CJS getter that throws for
    // another reason still snapshots \`undefined\`, as Node (\`cjs-interop.test.ts\`).
    const loader = loaderWith({
      '/work/barrel.cjs': `
Object.defineProperty(exports, '__esModule', { value: true });
exports.get = exports.STATUS_CODES = void 0;
var http_1 = require('node:http');
Object.defineProperty(exports, 'STATUS_CODES', { enumerable: true, get: function () { return http_1.STATUS_CODES; } });
Object.defineProperty(exports, 'get', { enumerable: true, get: function () { return http_1.get; } });`,
      '/work/via-barrel.mjs': `import { STATUS_CODES, get } from './barrel.cjs';
export const later = () => STATUS_CODES;
export const fn = () => get;`,
    });
    const via = (await loader.import('./via-barrel.mjs', FROM)) as Record<string, () => unknown>;
    expect(thrown(() => via.later?.())).toEqual(absentUse('http.STATUS_CODES'));
    expect(via.fn?.()).toBe((loader.require('http', FROM) as Record<string, unknown>).get);
  });

  it('a member whose read threw never yields a value, though a later read would not throw', async () => {
    // Node: the getter runs once, \`codes\` is an object. Here the first read throws, then the getter
    // is gone and a re-read would give \`undefined\`.
    const loader = loaderWith({
      '/work/once.cjs': `
exports.codes = undefined;
Object.defineProperty(exports, 'codes', {
  enumerable: true,
  configurable: true,
  get() { delete exports.codes; return require('node:http').STATUS_CODES; },
});`,
      '/work/via-once.mjs': `import { codes } from './once.cjs'; export const later = () => codes;`,
    });
    const via = (await loader.import('./via-once.mjs', FROM)) as Record<string, () => unknown>;
    expect(thrown(() => via.later?.())).toEqual(absentUse('http.STATUS_CODES'));
    expect(thrown(() => via.later?.())).toEqual(absentUse('http.STATUS_CODES'));
  });

  it('a file CJS getter throwing a value whose class check throws snapshots undefined, as Node', async () => {
    const loader = loaderWith({
      '/work/trap.cjs': `
const trap = new Proxy({}, { getPrototypeOf() { throw new Error('trap'); } });
exports.x = undefined;
Object.defineProperty(exports, 'x', { enumerable: true, get() { throw trap; } });`,
      '/work/via-trap.mjs': `import { x } from './trap.cjs'; export const read = () => x;`,
    });
    const via = (await loader.import('./via-trap.mjs', FROM)) as Record<string, () => unknown>;
    expect(via.read?.()).toBeUndefined();
  });

  it('a named import never inspects the value it reads: a revoked or trapped Proxy, as Node', async () => {
    const loader = loaderWith({
      '/work/proxies.cjs': `
const revocable = Proxy.revocable({}, {});
revocable.revoke();
exports.revoked = revocable.proxy;
exports.calls = 0;
exports.trapped = new Proxy({}, { getPrototypeOf() { exports.calls++; return null; } });`,
      '/work/via-proxies.mjs': `
import cjs, { revoked, trapped } from './proxies.cjs';
export const read = () => [revoked === cjs.revoked, trapped === cjs.trapped, cjs.calls];`,
    });
    const via = (await loader.import('./via-proxies.mjs', FROM)) as Record<string, () => unknown>;
    expect(via.read?.()).toEqual([true, true, 0]);
  });

  it('a binding no read of which threw reads with one map lookup, as before ADR-0621', async () => {
    const loader = loaderWith({ '/work/plain.cjs': 'exports.x = 1;' });
    const ns = (await loader.import('./plain.cjs', FROM)) as Record<string, unknown>;
    const has = vi.spyOn(Map.prototype, 'has');
    const get = vi.spyOn(Map.prototype, 'get');
    try {
      expect(ns.x).toBe(1);
      expect([has.mock.calls.length, get.mock.calls.length]).toEqual([0, 1]);
    } finally {
      has.mockRestore();
      get.mockRestore();
    }
  });

  it('a read of a thrown member during the rest of hydration (a cycle) throws, never undefined', async () => {
    const loader = loaderWith({
      '/work/root.mjs': `
import './child.mjs';
import * as ns from './c.cjs';
export function readGap() { return ns.get; }
export const observed = ns.later;`,
      '/work/child.mjs': `import { readGap } from './root.mjs'; globalThis.__absentReadGap = readGap;`,
      '/work/c.cjs': `
exports.get = undefined;
Object.defineProperty(exports, 'get', { enumerable: true, get() { return require('node:http').STATUS_CODES; } });
exports.later = undefined;
Object.defineProperty(exports, 'later', { enumerable: true, get() {
  try { return globalThis.__absentReadGap(); } catch (error) { return error.feature; }
} });`,
    });
    try {
      const root = (await loader.import('./root.mjs', FROM)) as Record<string, unknown>;
      expect(root.observed).toBe('http.STATUS_CODES');
    } finally {
      Reflect.deleteProperty(globalThis, '__absentReadGap');
    }
  });

  it('a missing name of a composed module still fails at link (ADR-0443)', async () => {
    const loader = loaderWith({ '/work/miss.mjs': `import { notAPathExport } from 'node:path';` });
    await expect(loader.import('./miss.mjs', FROM)).rejects.toThrow(SyntaxError);
  });
});

describe('Node’s builtin lists name an absent module', () => {
  it('builtinModules and isBuiltin', () => {
    for (const name of ['net', 'http', 'https']) {
      expect(builtinModules()).toContain(name);
      expect(moduleModule.builtinModules).toContain(name);
      expect(isBuiltin(name)).toBe(true);
      expect(isBuiltin(`node:${name}`)).toBe(true);
    }
    // Node lists only \`node:sqlite\`; rifty's registry also claims bare \`sqlite\`, composed or absent
    // (backlog runtime-js/process-module-loader-surface).
    expect(isBuiltin('node:sqlite')).toBe(true);
  });
});
