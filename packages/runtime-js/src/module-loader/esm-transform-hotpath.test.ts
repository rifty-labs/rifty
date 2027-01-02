import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import * as acorn from 'acorn';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../builtins/index.ts';
import { MANY_NAMES } from '../internal/linear-acorn.ts';
import { parseNotingAsync } from './async-context-rewrite.ts';
import { createSourceHelperNames } from './cjs-source-rewrite.ts';
import { analyzeCjsSource, rewriteCjsSource } from './cjs.ts';
import { transformEsm } from './esm-ast.ts';
import { planEsmDeclarations } from './esm-declaration-plan.ts';
import { collectImportReferenceRewrites } from './esm-import-references.ts';
import { createModuleLoader } from './loader.ts';

function withDisk<T>(files: Record<string, string>, run: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-esm-hotpath-'));
  try {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function createGuestLoader(files: Record<string, string>) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/work/${k}`, v])));
  return createModuleLoader(vfs, { cwd: '/work' });
}

const RICH_SYNTAX_MODULE = `
import def, { a, b as bb, fn, tag, Base, count, inc } from './dep.mjs';
import * as ns from './ns.mjs';

export class Box extends Base {
  #priv = a + bb;
  [a] = bb;
  static total = 0;
  static {
    Box.total += fn(a);
  }
  get [bb]() {
    return this.#priv;
  }
  compute(p = a, { [bb]: q = fn(p), ...rest } = { [bb]: 5 }, [r = def] = []) {
    const obj = { a, bb, [fn(a)]: tag\`hi:\${a}:\${bb}\` };
    const opt = ns?.run?.(a, ...[bb, p]) ?? (a ? bb : def);
    let acc = 0;
    for (let i = 0; i < 3; i++) acc += i + a;
    for (const item of [a, bb]) acc += item;
    for (const key in obj) if (key) acc++;
    let n = 0;
    while (n < a) {
      acc += a;
      n++;
    }
    let d = 0;
    do {
      acc += bb;
      d++;
    } while (d < a);
    if (a < 0) {
      acc += 100;
    } else {
      acc += bb;
    }
    switch (a) {
      case 2:
        acc += bb;
        break;
      default:
        acc += def;
    }
    outer: {
      try {
        if (acc > 0) throw new Error(String(a));
      } catch ({ message = String(bb) }) {
        acc += Number(message);
      } finally {
        acc = (acc++, acc + (#priv in this ? a : bb));
      }
      break outer;
    }
    const beforeLive = count;
    inc(4);
    const afterLive = count;
    return {
      acc,
      q,
      restKeys: Object.keys(rest),
      r,
      objKeys: Object.keys(obj),
      opt,
      boxed: new ns.Boxed(a, bb).sum,
      priv: this[bb],
      staticTotal: Box.total,
      beforeLive,
      afterLive,
      hasMeta: import.meta.url.endsWith('/main.mjs'),
    };
  }
  async *stream() {
    yield await Promise.resolve(fn(a));
    yield* [bb, def];
  }
}

export async function runAll() {
  const b = new Box();
  const syncRes = b.compute();
  const streamed = [];
  for await (const v of b.stream()) streamed.push(v);
  const dyn = await import('./part.mjs');
  const escaped = await \\u0065val("\\x69mport('./part.mjs')");
  return { syncRes, streamed, dyn: dyn.value, escaped: escaped.value };
}
`;

afterEach(() => vi.restoreAllMocks());

describe('ESM transform hot-path: explicit ESTree walk and Node parity', () => {
  it('makes zero Object.keys calls in collectImportReferenceRewrites over rich ESM syntax while keeping default fallback', () => {
    // Strip the direct-eval line so direct-eval-import.ts does not run its own sub-parse here.
    const sourceWithoutDirectEval = RICH_SYNTAX_MODULE.replace(/const escaped = .*;\n/, '');
    const { program } = parseNotingAsync(sourceWithoutDirectEval, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
      allowHashBang: true,
      locations: false,
    });
    const names = createSourceHelperNames(sourceWithoutDirectEval);
    const helpers = {
      dynamicImport: names.unique('__import'),
      importStatic: names.unique('__importStatic'),
      slots: names.unique('__slots'),
      importMeta: names.unique('import_meta'),
      importMetaUrl: names.unique('__importMetaUrl'),
      metaDirname: names.unique('__metaDirname'),
      metaFilename: names.unique('__metaFilename'),
      metaMain: names.unique('__metaMain'),
      assetPath: names.unique('__assetPath'),
      metaResolve: names.unique('__metaResolve'),
      runtimeObject: names.unique('__riftyObject'),
      topLevelAwait: names.unique('__tla'),
    };
    const declPlan = planEsmDeclarations(program, sourceWithoutDirectEval, helpers, (base) =>
      names.unique(base),
    );

    const keysSpy = vi.spyOn(Object, 'keys');
    const edits = collectImportReferenceRewrites(
      program,
      sourceWithoutDirectEval,
      declPlan.importedBindings,
      helpers,
    );
    expect(keysSpy).toHaveBeenCalledTimes(0);
    expect(edits.length).toBeGreaterThan(20);

    // Unknown/future ESTree node type still falls through to default Object.keys walk.
    const syntheticProgram = {
      type: 'Program',
      start: 0,
      end: 1,
      body: [
        {
          type: 'FutureExpression',
          start: 0,
          end: 1,
          inner: { type: 'Identifier', start: 0, end: 1, name: 'a' },
        },
      ],
    } as unknown as acorn.Program;
    const fallbackEdits = collectImportReferenceRewrites(
      syntheticProgram,
      'a',
      declPlan.importedBindings,
      helpers,
    );
    expect(keysSpy).toHaveBeenCalledTimes(1);
    expect(fallbackEdits).toHaveLength(1);
  });

  it('matches real Node across rich ESM syntax, live bindings, dynamic import, and escaped direct eval', async () => {
    const files = {
      'dep.mjs': [
        'export default 10;',
        'export const a = 2;',
        'export const b = 3;',
        'export const fn = (x) => x * 10;',
        'export const tag = (parts, ...vals) => parts.join("|") + "#" + vals.join(",");',
        'export class Base { constructor() { this.base = 1; } }',
        'export let count = 1;',
        'export function inc(n) { count += n; }',
      ].join('\n'),
      'ns.mjs': [
        'export const run = (...xs) => xs.reduce((s, v) => s + v, 0);',
        'export class Boxed { constructor(x, y) { this.sum = x + y; } }',
      ].join('\n'),
      'part.mjs': 'export const value = 117;\n',
      'main.mjs': RICH_SYNTAX_MODULE,
      'run.mjs':
        'import { runAll } from "./main.mjs"; console.log(JSON.stringify(await runAll()));',
    };

    const nodeOut = withDisk(files, (cwd) =>
      spawnSync(process.execPath, ['run.mjs'], { cwd, encoding: 'utf8' }),
    );
    expect(nodeOut.status, nodeOut.stderr).toBe(0);
    const expected = JSON.parse(nodeOut.stdout.trim());

    const loader = createGuestLoader(files);
    const main = (await loader.import('./main.mjs', '/work/run.mjs')) as {
      runAll: () => Promise<unknown>;
    };
    expect(await main.runAll()).toEqual(expected);
  });

  it('rewrites escaped direct eval calling import() in a zero-import module (Node parity)', async () => {
    // Neither literal "import" nor literal "eval" appears in source text.
    const files = {
      'main.mjs': 'export const obtain = () => \\u0065val("\\x69mport(\'./part.mjs\')");\n',
      'part.mjs': 'export const value = 117;\n',
      'run.mjs':
        'import { obtain } from "./main.mjs"; console.log(String((await obtain()).value));',
    };
    expect(files['main.mjs']).not.toContain('import');
    expect(files['main.mjs']).not.toContain('eval');

    const nodeOut = withDisk(files, (cwd) =>
      spawnSync(process.execPath, ['run.mjs'], { cwd, encoding: 'utf8' }),
    );
    expect(nodeOut.status, nodeOut.stderr).toBe(0);

    const loader = createGuestLoader(files);
    const main = (await loader.import('./main.mjs', '/work/run.mjs')) as {
      obtain: () => Promise<{ value: number }>;
    };
    expect(String((await main.obtain()).value)).toBe(nodeOut.stdout.trim());
  });
});

describe('Linear AsyncParser: >64 declarations parity and O(N) scaling', () => {
  const crowdedCases = (size: number) => {
    const crowd = Array.from({ length: size }, (_, i) => `const v${i} = ${i};`).join('\n');
    return {
      esmDupFirst: `${crowd}\nconst v0 = 999;\nexport { v0 };\n`,
      esmDupLast: `${crowd}\nlet v${size - 1} = 999;\nexport { v0 };\n`,
      esmDupWithExportConst: `export const v0 = 1;\n${Array.from({ length: size }, (_, i) => `export const e${i} = ${i};`).join('\n')}\nconst v0 = 2;\n`,
      esmDupWithFunction: `${crowd}\nfunction v10() {}\nexport { v0 };\n`,
      esmDupWithVar: `${crowd}\nvar v10 = 1;\nexport { v0 };\n`,
      esmValidExportList: `${crowd}\nexport { ${Array.from({ length: size }, (_, i) => `v${i}`).join(', ')} };\n`,
      esmForwardExportList: `export { ${Array.from({ length: size }, (_, i) => `v${i}`).join(', ')} };\n${crowd}\n`,
      esmDupExportSpecifier: `${crowd}\nexport { v0, v0 };\n`,
      esmProtoExportDefined: `${crowd}\nconst constructor = 1; const toString = 2; const hasOwnProperty = 3; const __proto__ = 4;\nexport { constructor, toString, hasOwnProperty, __proto__ };\n`,
      esmProtoExportMissing: `${crowd}\nexport { constructor, toString, hasOwnProperty, __proto__ };\n`,
      esmUndefinedExport: `${crowd}\nexport { missingExport };\n`,
      cjsDupAsync: `async function f() { return await 1; }\n${crowd}\nconst v0 = 999;\n`,
      cjsDupImport: `const load = () => import('./x.mjs');\n${crowd}\nlet v${size - 1} = 999;\n`,
      cjsDupEval: `const g = () => eval('1');\n${crowd}\nvar v10 = 1;\n`,
      cjsValidAsync: `async function f() { return await 1; }\n${crowd}\nmodule.exports = v0 + v${size - 1};\n`,
    };
  };

  it.each([-1, 0, 1])(
    'matches real Node and acorn SyntaxError verdicts across MANY_NAMES + %i declarations in ESM and CJS',
    (delta) => {
      const size = MANY_NAMES + delta;
      const cases = crowdedCases(size);

      // ESM cases via transformEsm vs acorn.parse vs real Node (--input-type=module)
      for (const [label, code] of [
        ['esmDupFirst', cases.esmDupFirst],
        ['esmDupLast', cases.esmDupLast],
        ['esmDupWithExportConst', cases.esmDupWithExportConst],
        ['esmDupWithFunction', cases.esmDupWithFunction],
        ['esmDupWithVar', cases.esmDupWithVar],
        ['esmValidExportList', cases.esmValidExportList],
        ['esmForwardExportList', cases.esmForwardExportList],
        ['esmDupExportSpecifier', cases.esmDupExportSpecifier],
        ['esmProtoExportDefined', cases.esmProtoExportDefined],
        ['esmProtoExportMissing', cases.esmProtoExportMissing],
        ['esmUndefinedExport', cases.esmUndefinedExport],
      ] as const) {
        let acornOk = true;
        try {
          acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
        } catch {
          acornOk = false;
        }
        let transformOk = true;
        try {
          transformEsm(code, `/${label}.mjs`);
        } catch (err) {
          transformOk = false;
          expect((err as { code?: string }).code, label).toBe('SYNTAX_ERROR');
        }
        expect(transformOk, `${label} vs acorn`).toBe(acornOk);

        const nodeCheck = withDisk({ 'case.mjs': code }, (cwd) =>
          spawnSync(process.execPath, ['--check', 'case.mjs'], { cwd, encoding: 'utf8' }),
        );
        expect(transformOk, `${label} vs Node`).toBe(nodeCheck.status === 0);
      }

      // CJS cases via analyzeCjsSource (+ rewriteCjsSource where routingToken matches) vs acorn.parse vs real Node
      for (const [label, code, routes] of [
        ['cjsDupAsync', cases.cjsDupAsync, false],
        ['cjsDupImport', cases.cjsDupImport, true],
        ['cjsDupEval', cases.cjsDupEval, true],
        ['cjsValidAsync', cases.cjsValidAsync, false],
      ] as const) {
        let acornOk = true;
        try {
          acorn.parse(code, {
            ecmaVersion: 'latest',
            sourceType: 'script',
            allowReturnOutsideFunction: true,
          });
        } catch {
          acornOk = false;
        }
        let cjsOk = true;
        try {
          analyzeCjsSource(code, `/${label}.cjs`);
        } catch (err) {
          cjsOk = false;
          expect((err as { code?: string }).code, label).toBe('SYNTAX_ERROR');
        }
        expect(cjsOk, `${label} analyzeCjsSource vs acorn`).toBe(acornOk);

        if (routes) {
          let rewriteOk = true;
          try {
            rewriteCjsSource(code, `/${label}.cjs`, '__imp');
          } catch (err) {
            rewriteOk = false;
            expect((err as { code?: string }).code, label).toBe('SYNTAX_ERROR');
          }
          expect(rewriteOk, `${label} rewriteCjsSource vs acorn`).toBe(acornOk);
        }

        const nodeCheck = withDisk({ 'case.cjs': code }, (cwd) =>
          spawnSync(process.execPath, ['--check', 'case.cjs'], { cwd, encoding: 'utf8' }),
        );
        expect(cjsOk, `${label} vs Node`).toBe(nodeCheck.status === 0);
      }
    },
  );

  it('avoids quadratic Array.prototype.indexOf scans in transformEsm for export const and export {} lists', () => {
    const countIndexOf = (run: () => void) => {
      let scanned = 0;
      const own = Array.prototype.indexOf;
      vi.spyOn(Array.prototype, 'indexOf').mockImplementation(function (this: unknown[], ...args) {
        scanned += this.length;
        return Reflect.apply(own, this, args);
      });
      try {
        run();
      } finally {
        vi.restoreAllMocks();
      }
      return scanned;
    };

    const exportConst = (n: number) =>
      Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n');
    const exportList = (n: number) =>
      `${Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join('\n')}\nexport { ${Array.from({ length: n }, (_, i) => `v${i}`).join(', ')} };`;

    // Raw acorn is quadratic (>3x when N doubles); transformEsm stays constant in array scan work.
    expect(
      countIndexOf(() =>
        acorn.parse(exportConst(1500), { ecmaVersion: 'latest', sourceType: 'module' }),
      ),
    ).toBeGreaterThan(
      3 *
        countIndexOf(() =>
          acorn.parse(exportConst(750), { ecmaVersion: 'latest', sourceType: 'module' }),
        ),
    );

    const ec750 = countIndexOf(() => transformEsm(exportConst(750), '/ec-750.mjs'));
    const ec1500 = countIndexOf(() => transformEsm(exportConst(1500), '/ec-1500.mjs'));
    expect(ec1500).toBe(ec750);

    const el750 = countIndexOf(() => transformEsm(exportList(750), '/el-750.mjs'));
    const el1500 = countIndexOf(() => transformEsm(exportList(1500), '/el-1500.mjs'));
    expect(el1500).toBe(el750);
  });

  it('ignores guest-mutated Map.prototype and Array.prototype[Symbol.iterator] when parsing >64 bindings', () => {
    const decls = Array.from({ length: MANY_NAMES + 36 }, (_, i) => `const v${i} = ${i};`).join(
      '\n',
    );
    const bigCjs = `async function f() { return await 1; }\n${decls}\nmodule.exports = v${MANY_NAMES + 35};\n`;
    const dupCjs = `async function f() { return await 1; }\n${decls}\nconst v0 = 999;\nmodule.exports = v0;\n`;
    const bigEsm = `${decls}\nexport { v0, v${MANY_NAMES + 35} };\n`;
    const loader = createGuestLoader({
      'big.cjs': bigCjs,
      'dup.cjs': dupCjs,
    });

    const origHas = Map.prototype.has;
    const origGet = Map.prototype.get;
    const origSet = Map.prototype.set;
    const origIter = Array.prototype[Symbol.iterator];
    const fail = (): never => {
      throw new Error('guest prototype called');
    };
    let reqResult: unknown;
    let dupParseErr: unknown;
    let dupAnalyzeErr: unknown;
    let bigTransformOk = false;
    let bigParseOk = false;
    try {
      // End-to-end require through module-loader with guest-sabotaged Map.prototype.has.
      Map.prototype.has = fail;
      reqResult = loader.require('./big.cjs');

      // Direct parse paths under sabotaged Map.prototype.{has,get,set} and Array.prototype[Symbol.iterator].
      Map.prototype.set = fail;
      Map.prototype.get = fail;
      Array.prototype[Symbol.iterator] = fail;
      parseNotingAsync(bigEsm, { ecmaVersion: 'latest', sourceType: 'module' });
      bigParseOk = true;
      try {
        parseNotingAsync(dupCjs, {
          ecmaVersion: 'latest',
          sourceType: 'script',
          allowReturnOutsideFunction: true,
        });
      } catch (err) {
        dupParseErr = err;
      }

      // No-op Map.prototype.set + always-0 Map.prototype.get must not hide duplicate declarations
      // or break valid ESM exports.
      Array.prototype[Symbol.iterator] = origIter;
      Map.prototype.has = origHas;
      Map.prototype.set = () => Map.prototype;
      Map.prototype.get = () => 0;
      try {
        analyzeCjsSource(dupCjs, '/work/dup.cjs');
      } catch (err) {
        dupAnalyzeErr = err;
      }
      transformEsm(bigEsm, '/work/big.mjs');
      bigTransformOk = true;
    } finally {
      Map.prototype.has = origHas;
      Map.prototype.get = origGet;
      Map.prototype.set = origSet;
      Array.prototype[Symbol.iterator] = origIter;
    }
    expect(reqResult).toBe(MANY_NAMES + 35);
    expect(bigParseOk).toBe(true);
    expect(String(dupParseErr)).toMatch(/already been declared/);
    expect(String(dupAnalyzeErr)).toMatch(/already been declared/);
    expect(bigTransformOk).toBe(true);
  });
});
