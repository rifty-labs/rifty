/**
 * An image's analysis table (ADR-0684) through the loader: a record answers only for a path under
 * the image's root whose bytes just read have the record's length and SHA-512. Records here are
 * made by hand, unlike any real one, so a row tells which analysis was compiled; digests are
 * `node:crypto`'s, not the table's own code.
 */
import { createHash } from 'node:crypto';
import { Session } from 'node:inspector';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analysisTableText } from './analysis-table-text.ts';
import { analysisTableLookup } from './analysis-table.ts';
import { cjsHelperNames } from './cjs-source-rewrite.ts';
import { createModuleLoader } from './loader.ts';
import { analyzeModule } from './module-analysis.ts';
import type { ModuleAnalysis } from './resolved-module-read.ts';
import '../builtins/index.ts';

const ROOT = '/img/lib';
const TEXT = "module.exports = 'from file';\n";
const at = TEXT.indexOf('from file');
/** A record whose rewrite turns the file's string into `from record`. */
const RECORD: ModuleAnalysis = {
  cjs: {
    helpers: cjsHelperNames(TEXT),
    edits: [{ start: at, end: at + 'from file'.length, text: 'from record' }],
  },
};
const encode = (text: string) => new TextEncoder().encode(text);
const sha512 = (bytes: Uint8Array) => createHash('sha512').update(bytes).digest('base64');
/** A table line of `[path, bytes the record is for, record]`. */
const line = (...rows: [string, Uint8Array, ModuleAnalysis][]) =>
  encode(
    JSON.stringify(
      Object.fromEntries(rows.map(([p, b, r]) => [p, [sha512(b), b.length, r]] as const)),
    ),
  );

function load(files: Record<string, string>, table: Uint8Array | undefined, entry: string) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  let loads = 0;
  const loader = createModuleLoader(vfs, {
    cwd: '/work',
    precomputedAnalysis: analysisTableLookup(ROOT, () => {
      loads++;
      return table;
    }),
  });
  return { value: outcome(() => loader.require(entry, '/work/main.js')), loads: () => loads };
}

function outcome(run: () => unknown): string {
  try {
    return String(run());
  } catch (error) {
    return `${(error as Error).name}: ${(error as Error).message}`;
  }
}

describe('image analysis table', () => {
  it('compiles the record of the bytes read under the root', () => {
    const { value, loads } = load(
      { [`${ROOT}/a.js`]: TEXT },
      line([`${ROOT}/a.js`, encode(TEXT), RECORD]),
      `${ROOT}/a.js`,
    );
    expect(value).toBe('from record');
    expect(loads()).toBe(1);
  });

  it('computes its own for other bytes at the path: one byte changed, the same length', () => {
    const other = TEXT.replace('file', 'fild');
    const table = line([`${ROOT}/a.js`, encode(TEXT), RECORD]);
    expect(load({ [`${ROOT}/a.js`]: other }, table, `${ROOT}/a.js`).value).toBe('from fild');
  });

  it('computes its own for a row of the bytes’ digest but another length', () => {
    const bytes = encode(TEXT);
    const row = [sha512(bytes), bytes.length + 1, RECORD];
    const table = encode(JSON.stringify({ [`${ROOT}/a.js`]: row }));
    expect(load({ [`${ROOT}/a.js`]: TEXT }, table, `${ROOT}/a.js`).value).toBe('from file');
  });

  it('computes its own for a record of other bytes: a foreign table at the path', () => {
    const table = line([`${ROOT}/a.js`, encode(`${TEXT} `), RECORD]);
    expect(load({ [`${ROOT}/a.js`]: TEXT }, table, `${ROOT}/a.js`).value).toBe('from file');
  });

  it('computes its own for the same bytes at a path outside the root, and asks no table', () => {
    const files = { '/work/a.js': TEXT, '/img/library.js': TEXT };
    const table = line(
      ['/work/a.js', encode(TEXT), RECORD],
      ['/img/library.js', encode(TEXT), RECORD],
    );
    for (const path of ['/work/a.js', '/img/library.js']) {
      const { value, loads } = load(files, table, path);
      expect(value).toBe('from file');
      expect(loads()).toBe(0);
    }
  });

  it('takes no row, record or edit a guest lends through `Object.prototype`', () => {
    const path = `${ROOT}/a.js`;
    const main = `
      const lent = ${JSON.stringify([sha512(encode(TEXT)), encode(TEXT).length, RECORD])};
      Object.prototype[${JSON.stringify(path)}] = lent;
      Object.prototype.cjs = lent[2].cjs;
      Object.prototype.edits = lent[2].cjs.edits;
      try {
        module.exports = require(${JSON.stringify(path)});
      } finally {
        delete Object.prototype[${JSON.stringify(path)}];
        delete Object.prototype.cjs;
        delete Object.prototype.edits;
      }
    `;
    // The table has a row for another file only, and its record has no `edits`.
    const table = line([`${ROOT}/b.js`, encode('1'), { cjs: { helpers: cjsHelperNames('1') } }]);
    const { value } = load(
      { [path]: TEXT, [`${ROOT}/b.js`]: '1', '/work/main.js': main },
      table,
      '/work/main.js',
    );
    // Node v24.16.0 prints `from file` for the same files.
    expect(value).toBe('from file');
  });

  it('compiles the text a `module.registerHooks` load hook gives for an image path, not the record', () => {
    const path = `${ROOT}/a.js`;
    const main = `
      const { registerHooks } = require('node:module');
      const hooks = registerHooks({
        load(url, context, next) {
          if (url.endsWith('/lib/a.js'))
            return { format: 'commonjs', source: "module.exports = 'from hook';", shortCircuit: true };
          return next(url, context);
        },
      });
      try {
        module.exports = require(${JSON.stringify(path)});
      } finally {
        hooks.deregister();
      }
    `;
    const table = line([path, encode(TEXT), RECORD]);
    // Node v24.16.0 prints `from hook` for the same files.
    expect(load({ [path]: TEXT, '/work/main.js': main }, table, '/work/main.js').value).toBe(
      'from hook',
    );
  });

  it('throws main’s compile error for a `}` that would close the wrapper, at an image path a record of other bytes names', () => {
    const path = `${ROOT}/a.js`;
    // Compiled inside the wrapper unchecked, its third line would run outside the module function.
    const files = { [path]: 'globalThis.__riftyRan = 1;\n}\nglobalThis.__riftyRan = 2;\n{\n' };
    const own = load(files, undefined, path).value;
    expect(own).toMatch(/^ModuleLoadError: Failed to compile CJS module \/img\/lib\/a\.js: /);
    const table = line([path, encode(TEXT), RECORD]);
    expect(load(files, table, path).value).toBe(own);
    expect(Reflect.get(globalThis, '__riftyRan')).toBeUndefined();
  });

  it('turns off on a line that does not parse or a load that throws; asks again after none', () => {
    const path = `${ROOT}/a.js`;
    const bytes = encode(TEXT);
    let asked = 0;
    const lookups = [
      analysisTableLookup(ROOT, () => {
        asked++;
        return encode('{"');
      }),
      analysisTableLookup(ROOT, () => {
        asked++;
        throw new Error('transport');
      }),
    ];
    for (const lookup of lookups) {
      expect(lookup(bytes, path)).toBeUndefined();
      expect(lookup(bytes, path)).toBeUndefined();
    }
    expect(asked).toBe(2);
    let calls = 0;
    const late = analysisTableLookup(ROOT, () =>
      ++calls < 3 ? undefined : line([path, bytes, RECORD]),
    );
    expect(late(bytes, path)).toBeUndefined();
    expect(late(bytes, path)).toBeUndefined();
    expect(late(bytes, path)).toEqual(RECORD);
    expect(late(bytes, path)).toEqual(RECORD);
    expect(calls).toBe(3);
  });

  it('writes what analyzeModule computes of each file, keyed by its digest and length', () => {
    const files: [string, Uint8Array][] = [
      [`${ROOT}/a.js`, encode("module.exports = typeof import('node:path');\n")],
      [`${ROOT}/e.js`, encode('export default 1;\n')],
      [`${ROOT}/x.json`, encode('{}')],
    ];
    const table = JSON.parse(analysisTableText(files));
    expect(Object.keys(table)).toEqual([`${ROOT}/a.js`, `${ROOT}/e.js`]);
    for (const [path, bytes] of files.slice(0, 2))
      expect(table[path]).toEqual([
        sha512(bytes),
        bytes.length,
        JSON.parse(JSON.stringify(analyzeModule(path, bytes))),
      ]);
    // Its own digest is the one a lookup checks: a record read back is analyzeModule's.
    const lookup = analysisTableLookup(ROOT, () => encode(analysisTableText(files)));
    const [path, bytes] = files[0]!;
    expect(lookup(bytes, path)).toEqual(analyzeModule(path, bytes));
    expect(Object.getPrototypeOf(lookup(bytes, path))).toBeNull();
  });
});

/** Calls of the three passes a record stands for, by V8's precise coverage of this thread. */
const PASSES = ['detectSyntax', 'analyzeCjsSource', 'assertCjsFunctionBody'] as const;
const session = new Session();
const post = <T>(method: string, params?: object) =>
  new Promise<T>((resolve, reject) =>
    session.post(method, params, (error, result) => (error ? reject(error) : resolve(result as T))),
  );
beforeAll(async () => {
  session.connect();
  await post('Profiler.enable');
  await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
});
afterAll(() => session.disconnect());
async function passCalls(): Promise<Record<(typeof PASSES)[number], number>> {
  const { result } = await post<{
    result: { url: string; functions: { functionName: string; ranges: { count: number }[] }[] }[];
  }>('Profiler.takePreciseCoverage');
  const counts = { detectSyntax: 0, analyzeCjsSource: 0, assertCjsFunctionBody: 0 };
  for (const script of result)
    if (script.url.includes('/module-loader/'))
      for (const fn of script.functions)
        if ((PASSES as readonly string[]).includes(fn.functionName))
          counts[fn.functionName as (typeof PASSES)[number]] += fn.ranges[0]?.count ?? 0;
  return counts;
}

describe('the passes a record stands for', () => {
  it('runs none of them for a file the table has; each once for one it has not', async () => {
    const text = "module.exports = typeof import('node:path');\n";
    const files: [string, Uint8Array][] = [[`${ROOT}/a.js`, encode(text)]];
    const table = encode(analysisTableText(files));
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ [`${ROOT}/a.js`]: text, '/work/b.js': text });
    const loader = createModuleLoader(vfs, {
      cwd: '/work',
      precomputedAnalysis: analysisTableLookup(ROOT, () => table),
    });
    await passCalls();
    expect(loader.require(`${ROOT}/a.js`, '/work/main.js')).toBe('object');
    expect(await passCalls()).toEqual({
      detectSyntax: 0,
      analyzeCjsSource: 0,
      assertCjsFunctionBody: 0,
    });
    expect(loader.require('/work/b.js', '/work/main.js')).toBe('object');
    expect(await passCalls()).toEqual({
      detectSyntax: 1,
      analyzeCjsSource: 1,
      assertCjsFunctionBody: 1,
    });
  });
});
