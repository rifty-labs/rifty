// A realm whose list has `zlibAbsent` for the zlib group (ADR-0616, ADR-0621): `node:zlib` imports with
// Node's names (live Node is the oracle), a function reads, every use throws by name, and what rifty runs without the
// guest asking for zlib (root stdio and streams, a same-realm child) needs none of it.
import { getBuiltinModule } from 'node:process';
import {
  NotImplementedError,
  listBuiltins,
  loadBuiltin,
  registerBuiltins,
  zlibAbsent,
} from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { groupHooks } from '../../internal/group-hooks.ts';
import { createModuleLoader } from '../../module-loader/loader.ts';
import { spawn } from '../child_process.ts';
import { resetSyncMirror } from '../fs-sync-mirror.ts';
import { writeFileSync } from '../fs.ts';
import { baseBuiltins } from './base.ts';
import { childProcessBuiltins } from './child-process.ts';
import { readlineBuiltins } from './readline.ts';
import { vmBuiltins } from './vm.ts';
import { wasiBuiltins } from './wasi.ts';
import { workerThreadsBuiltins } from './worker-threads.ts';

registerBuiltins([
  baseBuiltins,
  childProcessBuiltins,
  workerThreadsBuiltins,
  readlineBuiltins,
  vmBuiltins,
  wasiBuiltins,
  zlibAbsent,
]);

afterEach(() => resetSyncMirror());

const node = getBuiltinModule('node:zlib') as Record<string, unknown>;
const absent = (member: string) =>
  `Not implemented: ${member} (node:zlib is not in this sandbox: add the 'zlib' capability)`;
function thrown(use: () => unknown): unknown {
  try {
    use();
  } catch (error) {
    return error;
  }
  return 'no throw';
}

describe('node:zlib without the zlib group', () => {
  it('carries no zlib code: no hook, the absence in the registry', () => {
    expect(groupHooks.zlib).toBeUndefined();
    const zlib = loadBuiltin('node:zlib') as Record<string, unknown>;
    expect(zlib).toBe(loadBuiltin('zlib'));
    expect(Object.getPrototypeOf(zlib)).toBe(Object.prototype);
  });

  it("has Node's names: the enumerable ones and the deprecated constants Node hides", () => {
    const zlib = loadBuiltin('zlib') as Record<string, unknown>;
    expect(Object.keys(zlib)).toEqual(Object.keys(node));
    expect(Object.getOwnPropertyNames(zlib)).toEqual(Object.getOwnPropertyNames(node));
    expect('Z_NO_FLUSH' in zlib).toBe('Z_NO_FLUSH' in node);
    expect(Object.getOwnPropertyDescriptor(zlib, 'Z_NO_FLUSH')?.enumerable).toBe(false);
    // Not one of Node's names: `undefined`, as Node.
    expect(zlib.notAZlibName).toBe(node.notAZlibName);
  });

  // Node's read-only names (`create*`, `constants`, `codes`, the deprecated constants): no heir
  // takes a value, and the non-configurable ones stay, so no later read yields `undefined`.
  it("guards Node's read-only and non-configurable names as Node does", () => {
    const fresh = () => (zlibAbsent.builtins.zlib as () => Record<string, unknown>)();
    for (const name of Object.getOwnPropertyNames(node)) {
      const { writable, configurable } = Object.getOwnPropertyDescriptor(node, name)!;
      const zlib = fresh();
      expect(Object.getOwnPropertyDescriptor(zlib, name)?.configurable, name).toBe(configurable);
      expect(Reflect.deleteProperty(zlib, name), name).toBe(configurable);
      if (!configurable)
        expect(
          thrown(() => zlib[name]),
          name,
        ).toBeInstanceOf(NotImplementedError);
      const heir = Object.create(fresh()) as Record<string, unknown>;
      if (writable) {
        heir[name] = 1;
        expect(heir[name], name).toBe(1);
      } else if (typeof node[name] === 'function') {
        // Node's read-only data (`create*`): the write fails, as over Node's.
        expect(Reflect.set(heir, name, 1), name).toBe(false);
        expect(Object.hasOwn(heir, name), name).toBe(false);
      } else {
        expect(
          thrown(() => Reflect.set(heir, name, 1)),
          name,
        ).toBeInstanceOf(NotImplementedError);
        expect(Object.hasOwn(heir, name), name).toBe(false);
      }
    }
  });

  it('keeps its place in the builtin list', () => {
    expect(listBuiltins().slice(-4)).toEqual(['cluster', 'zlib', 'stream', 'stream/promises']);
  });

  it('every use throws NotImplementedError naming the member and the capability', () => {
    const zlib = loadBuiltin('zlib') as Record<
      'gzip' | 'gunzipSync' | 'createGzip' | 'crc32',
      () => unknown
    > & { constants: Record<string, number>; Z_NO_FLUSH: number };
    const uses: [string, () => unknown][] = [
      ['zlib.gzip', () => zlib.gzip()],
      ['zlib.gunzipSync', () => zlib.gunzipSync()],
      ['zlib.createGzip', () => zlib.createGzip()],
      ['zlib.crc32', () => zlib.crc32()],
      ['zlib.constants', () => zlib.constants.Z_OK],
      ['zlib.Z_NO_FLUSH', () => zlib.Z_NO_FLUSH],
    ];
    for (const [member, use] of uses)
      expect(thrown(use), member).toEqual(
        expect.objectContaining({
          name: 'NotImplementedError',
          feature: member,
          message: absent(member),
        }),
      );
  });

  it('imports by every way: require, named, namespace, default', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': '{}',
      '/work/named.mjs': `import zlib, { gzip, constants } from 'node:zlib';
export const linked = [typeof zlib, typeof gzip, typeof constants];`,
      '/work/vite.mjs': `import { gzip } from 'node:zlib';
import zlib from 'zlib';
import { promisify } from 'node:util';
export const compress = promisify(gzip);
export const same = gzip === zlib.gzip;`,
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    expect(loader.require('zlib')).toBe(loader.require('node:zlib'));
    // A data binding read at evaluation is a use: by name. A function binding is not.
    await expect(loader.import('/work/named.mjs')).rejects.toThrow(absent('zlib.constants'));
    const ns = (await loader.import('node:zlib')) as Record<string, () => unknown>;
    expect(() => ns.gzip?.()).toThrow(absent('zlib.gzip'));
    expect(() => ns.constants).toThrow(absent('zlib.constants'));
    // Vite 7.3.6's load (`chunks/config.js`): links, promisifies; only the call throws.
    const vite = (await loader.import('/work/vite.mjs')) as {
      compress: (input: string) => Promise<unknown>;
      same: boolean;
    };
    expect(vite.same).toBe(true);
    await expect(vite.compress('x')).rejects.toThrow(absent('zlib.gzip'));
  });
});

type NodeStream = typeof import('node:stream');

describe('what rifty runs without the guest asking for zlib', () => {
  it('root stdio and node:stream need no zlib', async () => {
    const { Readable, Writable, pipeline } = loadBuiltin('stream') as unknown as NodeStream;
    const seen: string[] = [];
    await new Promise<void>((resolve, reject) =>
      pipeline(
        Readable.from(['a', 'b']),
        new Writable({
          write(chunk, _encoding, done) {
            seen.push(String(chunk));
            done();
          },
        }),
        (error) => (error ? reject(error) : resolve()),
      ),
    );
    expect(seen).toEqual(['a', 'b']);
    const process = loadBuiltin('process') as unknown as NodeJS.Process;
    expect(typeof process.stdout.write).toBe('function');
  });

  it("a same-realm child gets the registry's absence, and its stdio runs", async () => {
    const savedIsolation = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
    Object.defineProperty(globalThis, 'crossOriginIsolated', {
      configurable: true,
      writable: true,
      value: false,
    });
    writeFileSync(
      '/zlib-child.js',
      `
const zlib = require('zlib');
let use;
try { zlib.gzipSync('x'); } catch (error) { use = [error.name, error.feature]; }
process.stdout.write(JSON.stringify({
  same: zlib === require('node:zlib'),
  keys: Object.keys(zlib).length,
  use,
}));
`,
    );
    try {
      const child = spawn('node', ['/zlib-child.js']);
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
      });
      const code = await new Promise<number | null>((resolve) => {
        child.once('close', (exitCode) => resolve(exitCode as number | null));
      });
      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toEqual({
        same: true,
        keys: Object.keys(node).length,
        use: ['NotImplementedError', 'zlib.gzipSync'],
      });
    } finally {
      if (savedIsolation) Object.defineProperty(globalThis, 'crossOriginIsolated', savedIsolation);
      else Reflect.deleteProperty(globalThis, 'crossOriginIsolated');
    }
  });
});
