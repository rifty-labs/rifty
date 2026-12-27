/**
 * `node-source-map.js` as a file (ADR-0670): read by the first stack that has a map. Without it a stack
 * shows the built files and says why once; a call that asks for a map fails by name, and the next one
 * reads again.
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as native from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRuntimeGlobal } from '../../src/internal/worker-globals.ts';
import type { SourceMapsRecord } from '../../src/source-maps/index.ts';
import '../../src/builtins/index.ts'; // transformed here: too long for the first hook on a busy machine

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
const FILE = fileURLToPath(
  new URL('../../src/source-maps/generated/node-source-map.js', import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), 'source-map-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MAP = { version: 3, sources: ['a.ts'], names: [], mappings: 'AACA' };
type Compiled = { _compile(source: string, file: string): void };
type Load = (path: string) => Record<string, unknown>;
let directory: string;
let newProgram: () => Load;
let maps: typeof import('../../src/source-maps/index.ts');
let told: string[];
const at = () => join(directory, 'node-source-map.js');
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(root, 'at-'));
  (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = directory;
  await import('../../src/builtins/index.ts');
  const { createModuleLoader } = await import('../../src/module-loader/loader.ts');
  maps = await import('../../src/source-maps/index.ts');
  told = [];
  vi.spyOn(process, 'emitWarning').mockImplementation((text) => void told.push(String(text)));
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/app/package.json': '{}',
    '/app/plain.js': "exports.make = () => new Error('sourceMappingURL=');",
    '/app/a.js': `exports.make = () => new Error('x');\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(MAP))}`,
  });
  newProgram = () => {
    const loader = createModuleLoader(vfs, { cwd: '/app' });
    return (path) => loader.require(path, '/app/plain.js') as Record<string, unknown>;
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  maps.startSourceMaps(false);
  const { unpublishRuntimeGlobal } = await import('../../src/internal/worker-globals.ts');
  unpublishRuntimeGlobal('sourceMaps');
  delete (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL];
});

const failure = (reason: string) =>
  `rifty: source maps could not load node-source-map.js (${at()}): ${reason}`;
const module = (load: Load) => load('node:module') as unknown as typeof native;
const make = (load: Load) => (load('./a.js').make as () => Error)();
const realmHook = Error.prepareStackTrace;
/** The text the realm's default gives. */
const stackOf = async (error: Error): Promise<string> => {
  const { formatStackTrace } = await import('../../src/internal/error-stack-hook.ts');
  Error.prepareStackTrace = (e, trace) => formatStackTrace(e, trace);
  try {
    return error.stack as string;
  } finally {
    Error.prepareStackTrace = realmHook;
  }
};

describe('node-source-map.js', () => {
  it('is not read before a stack that has a map', async () => {
    const load = newProgram();
    maps.startSourceMaps(true);
    load('./plain.js');
    expect(module(load).findSourceMap('/app/a.js')).toBeUndefined();
    expect(module(load).getSourceMapsSupport().enabled).toBe(true);
    expect(await stackOf(new Error('no map'))).toContain('Error: no map\n    at ');
    // A map somewhere in the program is not one in this trace.
    load('./a.js');
    expect(await stackOf((load('./plain.js') as { make(): Error }).make())).toContain(
      'plain.js:1:',
    );
    expect(told).toEqual([]);
    maps.startSourceMaps(false);
    load('./a.js');
    expect(module(load).findSourceMap('/app/a.js')).toBeUndefined();
    expect(await stackOf(make(load))).toContain('/app/a.js:1:');
    expect(told).toEqual([]);
  });

  it.each([
    ['a missing file', undefined, 'ENOENT'],
    ['an HTML fallback page', '<!doctype html>', 'Unexpected token'],
    ['a cut file', readFileSync(FILE, 'utf8').slice(0, 9_000), ''],
    ['an empty file', '', 'not the file'],
  ])('%s: the stack stays the built file’s and says why once', async (_name, text, reason) => {
    if (text !== undefined) writeFileSync(at(), text);
    const load = newProgram();
    maps.startSourceMaps(true);
    for (let turn = 0; turn < 2; turn++)
      expect(await stackOf(make(load))).toContain('/app/a.js:1:');
    expect(told).toEqual([expect.stringContaining(`not mapped: ${failure(reason)}`)]);
    const { SourceMap, findSourceMap } = module(load);
    for (const call of [() => new SourceMap(MAP as never), () => findSourceMap('/app/a.js')])
      expect(call).toThrow(failure(reason));
    copyFileSync(FILE, at());
    // A stack asks once; a call that wants a map asks again.
    expect(await stackOf(make(load))).toContain('/app/a.js:1:');
    expect(new SourceMap(MAP as never).findEntry(0, 0)).toMatchObject({ originalLine: 1 });
    expect(await stackOf(make(load))).toContain('(/app/a.ts:2:1)');
    expect(told).toHaveLength(1);
  });

  it('the fatal report knows a source by the place a stack writes', () => {
    copyFileSync(FILE, at());
    const load = newProgram();
    maps.startSourceMaps(true);
    const sources = ['lib.ts?x=2', 'lib~2.ts#a', 'webpack://app/./b.ts'];
    const own = new (module(load))('/app/own.js') as unknown as Compiled;
    const map = btoa(JSON.stringify({ ...MAP, sources }));
    own._compile(`0;\n//# sourceMappingURL=data:application/json;base64,${map}`, '/app/own.js');
    expect(maps.isMappedSource('/app/lib.ts')).toBe(false);
    expect(module(load).findSourceMap('/app/own.js')).toBeDefined();
    for (const place of ['/app/lib.ts', '/app/lib~2.ts', 'webpack://app/b.ts'])
      expect(maps.isMappedSource(place), place).toBe(true);
    expect(maps.isMappedSource('/app/own.js')).toBe(false);
  });

  it('a fatal report checks each place once and the next sees a replaced map', async () => {
    copyFileSync(FILE, at());
    const { formatFatalReport } = await import('../../src/builtins/fatal-report.ts');
    const load = newProgram();
    maps.startSourceMaps(true);
    const own = new (module(load))('/app/own.js') as unknown as Compiled;
    const replace = (source: string) => {
      const map = btoa(JSON.stringify({ ...MAP, sources: [source] }));
      own._compile(`0;\n//# sourceMappingURL=data:application/json;base64,${map}`, '/app/own.js');
      expect(module(load).findSourceMap('/app/own.js')).toBeDefined();
    };
    const error = new Error('boom');
    const first = '    at a (/app/first.ts:1:2)';
    const second = '    at b (webpack://app/second.ts:3:4)';
    const alias = '    at c (file:///app/first.ts?x:5:6)';
    error.stack = ['Error: boom', first, second, alias, second].join('\n');
    const frames = () =>
      formatFatalReport(error)
        .split('\n')
        .filter((line) => line.startsWith('    at '));

    replace('first.ts#source');
    // Observe actual file URL conversions, independent of machine speed.
    const reads = vi.spyOn(URL.prototype, 'pathname', 'get');
    const before = frames();
    const conversions = reads.mock.calls.length;
    reads.mockRestore();
    expect(before).toEqual([first, alias]);
    expect(conversions).toBeLessThanOrEqual(2);

    replace('webpack://app/second.ts');
    expect(frames()).toEqual([second, second]);
  });

  it('a stack is read whatever the warning does', async () => {
    const load = newProgram();
    maps.startSourceMaps(true);
    vi.spyOn(process, 'emitWarning').mockImplementation(() => {
      throw new Error('from emitWarning');
    });
    expect(await stackOf(make(load))).toContain('/app/a.js:1:');
  });

  it('of a file loaded again only the last text is held', () => {
    const load = newProgram();
    maps.startSourceMaps(true);
    const { _cache } = module(load) as unknown as { _cache: Record<string, object> };
    const kept: object[] = [];
    for (let turn = 0; turn < 3; turn++) {
      load('./a.js');
      kept.push(_cache['/app/a.js'] as object);
      Reflect.deleteProperty(_cache, '/app/a.js');
    }
    const { pending, modules } = readRuntimeGlobal('sourceMaps') as SourceMapsRecord;
    expect(pending.size).toBe(1);
    expect(kept.map((own) => (modules.get(own) as unknown as Map<string, unknown>).size)).toEqual([
      0, 0, 1,
    ]);
  });

  it('a CommonJS module is not held by its map', async () => {
    const load = newProgram();
    maps.startSourceMaps(true);
    const compiled = (() => {
      const own = new (module(load))('/app/own.js');
      own._compile('0;\n//# sourceMappingURL=a.js.map', '/app/own.js');
      return new WeakRef(own);
    })();
    const text = () => [...(readRuntimeGlobal('sourceMaps')?.pending ?? [])][0]?.[1];
    expect(text()?.deref()?.size).toBe(1);
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    for (let turn = 0; turn < 5 && compiled.deref(); turn++) {
      await new Promise(setImmediate);
      gc();
    }
    expect(compiled.deref()).toBeUndefined();
    expect(text()?.deref()).toBeUndefined();
  });

  // Without cross-origin isolation programs share a realm: Node's next process starts without either.
  it('the next program starts with its own choice and without the maps of the one before', () => {
    copyFileSync(FILE, at());
    const first = newProgram();
    maps.startSourceMaps(true);
    first('./a.js');
    const { findSourceMap, setSourceMapsSupport } = module(first);
    expect(findSourceMap('/app/a.js')?.payload.sources).toEqual(['file:///app/a.ts']);
    setSourceMapsSupport(false, { nodeModules: true, generatedCode: true });
    const second = newProgram();
    maps.startSourceMaps(false);
    expect({ ...module(second).getSourceMapsSupport() }).toEqual({
      enabled: false,
      nodeModules: false,
      generatedCode: false,
    });
    expect(module(second).findSourceMap('/app/a.js')).toBeUndefined();
    second('./a.js');
    expect(module(second).findSourceMap('/app/a.js')).toBeUndefined();
  });
});
