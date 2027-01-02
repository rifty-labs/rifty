/**
 * The loader's analysis of template modules computed at template build (ADR-0572 Corrections
 * 2026-12-21), over the four-library artifact. Equivalence: each template `.js` / `.cjs`'s packed
 * record, read through the index a guest builds of the pack, is what the guest's loader computes
 * without one (syntax detection, helper names, the text compiled, its function-body check passed;
 * a module whose analysis or check throws has none, so the loader throws its own error); every
 * module the libraries load has one; a file the guest replaces is compiled from its own text; an
 * intrinsic the guest replaces changes no record read.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { LayeredFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { writeLayeredState } from '../../isolate-guest/src/template-layer.ts';
import { drive } from '../../isolate-guest/tests/snapshot-support.ts';
import { assertCjsFunctionBody } from '../../runtime-js/src/module-loader/cjs-factory.ts';
import {
  type CjsAnalysis,
  analyzedCjsSource,
} from '../../runtime-js/src/module-loader/cjs-source-rewrite.ts';
import { analyzeCjsSource } from '../../runtime-js/src/module-loader/cjs.ts';
import { moduleTexts } from '../../runtime-js/src/module-loader/resolved-module-read.ts';
import { detectJavaScriptKind } from '../../runtime-js/src/module-loader/resolver-profile.ts';
import { createSandbox, registerTemplate } from '../src/index.ts';
import { registeredTemplate } from '../src/template.ts';
import { workers } from './support.ts';
import { LIBRARIES, closeRegistry, libraryArtifact } from './template-artifact.ts';

const LONG = { timeout: 600_000 };
afterAll(closeRegistry);
const work = mkdtempSync(join(tmpdir(), 'isolate-host-template-analysis-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
workers();

let registered: ReturnType<typeof registerTemplate> | undefined;
const identity = () => {
  registered ??= libraryArtifact().then((a) => registerTemplate(a.archive));
  return registered;
};

type Index = ReturnType<typeof registeredTemplate>['index'] & {
  analysis(bytes: Uint8Array): { syntax?: string; cjs?: CjsAnalysis } | undefined;
};
const indexOf = async (): Promise<Index> => registeredTemplate(await identity()).index as Index;

/** Every file of the template, by path. */
function files(index: Index): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const stack = ['/'];
  for (let dir = stack.pop(); dir !== undefined; dir = stack.pop())
    for (const name of index.children(dir)) {
      const path = dir === '/' ? `/${name}` : `${dir}/${name}`;
      const e = index.get(path) as unknown as { dir: boolean; bytes: Uint8Array; link?: string };
      if (e.dir) stack.push(path);
      else if (e.link === undefined) out.set(path, e.bytes);
    }
  return out;
}

/**
 * What the guest's loader computes of `bytes` read at `path` with no record: the analysis, kept
 * if its text also passes `compileCjsFactory`'s function-body check (a record skips that check).
 */
function live(path: string, bytes: Uint8Array) {
  const { compiled, cjs } = moduleTexts(bytes);
  const syntax = path.endsWith('.js') ? detectJavaScriptKind(undefined, compiled, true) : undefined;
  let analysis: CjsAnalysis | undefined;
  try {
    analysis = analyzeCjsSource(cjs, path);
    assertCjsFunctionBody(analyzedCjsSource(cjs, analysis).source, path);
  } catch {
    analysis = undefined;
  }
  return { cjs, syntax, analysis };
}

/** What the four libraries `require` as ES modules. */
const ES_MODULES = ['async-function/require.mjs', 'generator-function/require.mjs'];

describe('template module analysis (ADR-0572 Corrections 2026-12-21)', () => {
  it(
    'each packed record is what the loader computes of the file without it',
    async () => {
      const index = await indexOf();
      const differ: string[] = [];
      const counts = { modules: 0, cjs: 0, esm: 0, rewritten: 0, none: 0 };
      for (const [path, bytes] of files(index)) {
        const record = index.analysis(bytes);
        if (!path.endsWith('.js') && !path.endsWith('.cjs')) {
          if (record !== undefined) differ.push(`${path}: a record for a non-module`);
          continue;
        }
        counts.modules++;
        const own = live(path, bytes);
        if (record?.syntax !== own.syntax) differ.push(`${path}: syntax ${record?.syntax}`);
        if (own.syntax === 'esm') counts.esm++;
        if (own.analysis === undefined) {
          counts.none++;
          if (record?.cjs !== undefined) differ.push(`${path}: a record where the loader throws`);
          continue;
        }
        counts.cjs++;
        const text = analyzedCjsSource(own.cjs, own.analysis);
        if (text.source !== own.cjs) counts.rewritten++;
        if (record?.cjs === undefined) differ.push(`${path}: no record`);
        else if (
          record.cjs.helpers.join() !== own.analysis.helpers.join() ||
          !isDeepStrictEqual(analyzedCjsSource(own.cjs, record.cjs), text)
        )
          differ.push(`${path}: another analysis`);
      }
      expect(differ).toEqual([]);
      // The rows that tell records apart: rewritten texts, ES module verdicts, analyses that throw.
      expect(counts.modules).toBe(4543);
      // `Function`, `import()` and `eval` sites (33 files, ADR-0641) and async code (26 more, ADR-0636).
      expect(counts.rewritten).toBe(59);
      expect(counts.esm).toBeGreaterThan(300);
      expect(counts.none).toBeGreaterThan(300);
    },
    LONG,
  );

  it(
    'every JavaScript module the four libraries load has a record, its CommonJS analysis included',
    async () => {
      const index = await indexOf();
      const sb = await createSandbox({ template: await identity() });
      await sb.writeFile(
        '/workspace/main.js',
        `for (const name of ${JSON.stringify(Object.keys(LIBRARIES))}) require(name);
         console.log(JSON.stringify(Object.keys(require.cache)));`,
      );
      const r = await sb.exec('main.js');
      expect(r).toMatchObject({ exitCode: 0, stderr: '' });
      const loaded = (JSON.parse(r.stdout) as string[]).filter(
        (p) => p.startsWith('/node_modules/') && !p.endsWith('.json'),
      );
      // As in Node, `require.cache` has the ES modules `require` loaded: no CommonJS analysis is theirs.
      const modules = loaded.filter((p) => p.endsWith('.mjs'));
      expect(modules.map((p) => p.split('/').slice(-2).join('/')).sort()).toEqual(ES_MODULES);
      expect(loaded.length - modules.length).toBe(800);
      const all = files(index);
      const missing = loaded.filter((p) => {
        if (modules.includes(p)) return false;
        const bytes = all.get(p);
        return bytes === undefined || index.analysis(bytes)?.cjs === undefined;
      });
      expect(missing).toEqual([]);
      await sb.destroy();
    },
    LONG,
  );

  it(
    'a template module the guest replaced is compiled from its own text',
    async () => {
      const index = await indexOf();
      const main = '/node_modules/pptxgenjs/dist/pptxgen.cjs.js';
      // The record of the original rewrites its `import()`s: applied to another text it breaks it.
      expect(index.analysis(files(index).get(main) as Uint8Array)?.cjs?.edits?.length).toBe(3);
      const sb = await createSandbox({ template: await identity() });
      await sb.writeFile(
        '/workspace/main.js',
        `const fs = require('fs');
         const main = require.resolve('pptxgenjs');
         fs.writeFileSync(main, "module.exports = typeof import('node:path');\\n");
         console.log(main, require('pptxgenjs'));`,
      );
      expect(await sb.exec('main.js')).toMatchObject({
        exitCode: 0,
        stdout: `${main} object\n`,
        stderr: '',
      });
      await sb.destroy();
    },
    LONG,
  );

  it(
    'a guest that replaced intrinsics a record is read with loads template modules as Node v24.16.0 does',
    async () => {
      const sb = await createSandbox({ template: await identity() });
      // Each would hand the reader another record (a path's text, its place, its edits): Node prints
      // `function function` for all three.
      await sb.writeFile(
        '/workspace/main.js',
        `String.fromCharCode = () => 'x';
         const get = WeakMap.prototype.get;
         WeakMap.prototype.get = function (k) {
           const v = get.call(this, k);
           return Array.isArray(v) && v.length === 2 ? [0, 0] : v;
         };
         const push = Array.prototype.push;
         Array.prototype.push = function (...a) {
           if (a.length === 1 && a[0] && typeof a[0] === 'object' && 'start' in a[0])
             a[0] = { start: 0, end: 0, text: 'x' };
           return push.apply(this, a);
         };
         console.log(typeof require('pptxgenjs'), typeof require('docx').Document);`,
      );
      expect(await sb.exec('main.js')).toMatchObject({
        exitCode: 0,
        stdout: 'function function\n',
        stderr: '',
      });
      await sb.destroy();
    },
    LONG,
  );

  it(
    'a guest with an index accessor on Array.prototype loads template modules as Node v24.16.0 does',
    async () => {
      const sb = await createSandbox({ template: await identity() });
      // A hole reads the getter; a write to a missing index calls the setter: one that drops a
      // record's `[` or an edit would hand the reader another record. Node: `function function`.
      await sb.writeFile(
        '/workspace/main.js',
        `const drop = (v) => v === 91 || (v !== null && typeof v === 'object' && 'start' in v);
         Object.defineProperty(Array.prototype, '0', {
           configurable: true,
           get() { return 120; },
           set(v) {
             if (drop(v)) return;
             Object.defineProperty(this, '0', { value: v, writable: true, enumerable: true, configurable: true });
           },
         });
         let r;
         try { r = typeof require('pptxgenjs') + ' ' + typeof require('docx').Document; }
         catch (e) { r = 'threw ' + e.message.split('\\n')[0]; }
         delete Array.prototype[0];
         console.log(r);`,
      );
      expect(await sb.exec('main.js')).toMatchObject({
        exitCode: 0,
        stdout: 'function function\n',
        stderr: '',
      });
      await sb.destroy();
    },
    LONG,
  );

  /**
   * The built guest bundle in isolated-vm over the real pack, as the worker restores it (`entry.ts`'s
   * layered FS behind `copyOnReadFs`): `code` run once, then the loader's record lookups. The recorded
   * and the live path are equal by design, so only these counts show a lookup that misses.
   */
  async function lookups(code: string) {
    const template = registeredTemplate(await identity());
    const packFile = join(work, 'pack');
    const bytesFile = join(work, 'state');
    writeFileSync(packFile, template.pack);
    writeFileSync(
      bytesFile,
      writeLayeredState(
        new LayeredFsSync(template.index as ConstructorParameters<typeof LayeredFsSync>[0]),
        { maxBytes: 1 << 30 },
      ),
    );
    const [, restored, run, counted] = await drive([
      { op: 'isolate', memoryLimit: 1024 },
      { op: 'restoreLayered', packFile, bytesFile, options: { template: null, maxBytes: 1 << 30 } },
      { op: 'run', code },
      { op: 'records' },
    ]);
    expect(restored).toEqual({ ok: true });
    return { run, records: counted?.records };
  }
  /** What `require.cache` printed holds: modules of untouched template files, and the rest. */
  const split = (stdout: string, touched: readonly string[] = []) => {
    const ids = JSON.parse(
      stdout.slice(stdout.lastIndexOf('\n', stdout.length - 2) + 1),
    ) as string[];
    const recorded = ids.filter(
      (p) => p.startsWith('/node_modules/') && !/\.(json|mjs)$/.test(p) && !touched.includes(p),
    );
    return { hits: recorded.length, misses: ids.length - recorded.length };
  };
  const CACHE = 'console.log(JSON.stringify(Object.keys(require.cache)));';

  it(
    'every module the four libraries load from an untouched template file takes its record',
    async () => {
      const { run, records } = await lookups(
        `for (const name of ${JSON.stringify(Object.keys(LIBRARIES))}) require(name); ${CACHE}`,
      );
      expect(run).toMatchObject({ exitCode: 0, stderr: '' });
      const cached = split(run?.stdout ?? '');
      // `.json` skips `precomputedAnalysis` (0 misses); the 2 `ES_MODULES` `.mjs` files now hit
      // precomputed ESM plans (pack v5), and each imports its package's `index.js` once more.
      expect(cached).toEqual({ hits: 800, misses: 17 });
      expect(records).toEqual({
        hits: cached.hits + 4,
        misses: 0,
        esmPlanHits: 2,
        liveEsmTransforms: 0,
      });
    },
    LONG,
  );

  it(
    'a template module reached through a link takes its record; one the guest rewrote takes none',
    async () => {
      const linked = await lookups(
        `const fs = require('fs');
         fs.symlinkSync(require.resolve('pptxgenjs'), '/workspace/p.js');
         require('/workspace/p.js'); ${CACHE}`,
      );
      expect(linked.run).toMatchObject({ exitCode: 0, stderr: '' });
      const ids = linked.run?.stdout ?? '';
      expect(ids).toContain('"/node_modules/pptxgenjs/dist/pptxgen.cjs.js"');
      expect(ids).not.toContain('/workspace/p.js');
      // `require.resolve` reads the file too (rifty's resolver reads what it resolves): the +1; the
      // `require` through the link reads it once (it runs once, as in Node).
      expect(linked.records).toEqual({
        hits: split(ids).hits + 1,
        misses: 0,
        esmPlanHits: 0,
        liveEsmTransforms: 0,
      });
      expect(split(ids).hits).toBeGreaterThan(10);
      // Node v24.16.0 prints `object` (the file's own text, compiled from it).
      const main = '/node_modules/pptxgenjs/dist/pptxgen.cjs.js';
      const rewritten = await lookups(
        `require('fs').writeFileSync(${JSON.stringify(main)}, "module.exports = typeof import('node:path');\\n");
         console.log(require('pptxgenjs')); ${CACHE}`,
      );
      expect(rewritten.run).toMatchObject({ exitCode: 0, stderr: '' });
      expect(rewritten.run?.stdout?.startsWith('object\n')).toBe(true);
      expect(rewritten.records).toEqual({
        hits: 0,
        misses: 1,
        esmPlanHits: 0,
        liveEsmTransforms: 0,
      });
    },
    LONG,
  );

  it(
    'guest code run while a read resolves moves no record onto the text read',
    async () => {
      const main = '/node_modules/pptxgenjs/dist/pptxgen.cjs.js';
      // rifty's scope walk calls a guest's `Map.prototype.get` (Node's never does: there the file
      // stays); the template file it moves onto the module just read has a record, the text read none.
      const { run, records } = await lookups(
        `const fs = require('fs');
         fs.writeFileSync('/workspace/package.json', '{}');
         fs.writeFileSync('/workspace/a.js', "module.exports = 'own';\\n");
         const get = Map.prototype.get;
         let armed = true;
         Map.prototype.get = function (k) {
           if (armed && k === '/workspace/package.json') {
             armed = false;
             fs.renameSync(${JSON.stringify(main)}, '/workspace/a.js');
           }
           return get.call(this, k);
         };
         let r;
         try { r = require('/workspace/a.js'); } catch (e) { r = 'threw ' + e.message.split('\\n')[0]; }
         Map.prototype.get = get;
         console.log(r);`,
      );
      // Node v24.16.0 prints `own`.
      expect(run).toMatchObject({ exitCode: 0, stdout: 'own\n', stderr: '' });
      expect(records).toEqual({ hits: 0, misses: 1, esmPlanHits: 0, liveEsmTransforms: 0 });

      // Same invariant when a guest hooks `String.prototype.endsWith` during `findScope`.
      const byEndsWith = await lookups(
        `const fs = require('fs');
         fs.mkdirSync('/workspace/sub', { recursive: true });
         fs.writeFileSync('/workspace/sub/package.json', '{}');
         fs.writeFileSync('/workspace/sub/a.js', "module.exports = 'own';\\n");
         const endsWith = String.prototype.endsWith;
         let armed = true;
         String.prototype.endsWith = function (s, end) {
           if (armed && String(this) === '/workspace/sub/package.json') {
             armed = false;
             fs.renameSync(${JSON.stringify(main)}, '/workspace/sub/a.js');
           }
           return endsWith.call(this, s, end);
         };
         let r;
         try { r = require('/workspace/sub/a.js'); } catch (e) { r = 'threw ' + e.message.split('\\n')[0]; }
         String.prototype.endsWith = endsWith;
         console.log(r, armed);`,
      );
      expect(byEndsWith.run).toMatchObject({ exitCode: 0, stdout: 'own false\n', stderr: '' });
      expect(byEndsWith.records).toEqual({
        hits: 0,
        misses: 1,
        esmPlanHits: 0,
        liveEsmTransforms: 0,
      });
    },
    LONG,
  );
});
