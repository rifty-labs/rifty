/**
 * The loader's analysis of template modules computed at template build (ADR-0572 Corrections
 * 2026-12-21), over the four-library artifact. Equivalence: each template `.js` / `.cjs`'s packed
 * record, read through the index a guest builds of the pack, is what the guest's loader computes
 * without one (syntax detection, helper names, the text compiled, its function-body check passed;
 * a module whose analysis or check throws has none, so the loader throws its own error); every
 * module the libraries load has one; a file the guest replaces is compiled from its own text; an
 * intrinsic the guest replaces changes no record read.
 */
import { afterAll, describe, expect, it } from 'vitest';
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
    assertCjsFunctionBody(analyzedCjsSource(cjs, analysis), path);
  } catch {
    analysis = undefined;
  }
  return { cjs, syntax, analysis };
}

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
        if (text !== own.cjs) counts.rewritten++;
        if (record?.cjs === undefined) differ.push(`${path}: no record`);
        else if (
          record.cjs.helpers.join() !== own.analysis.helpers.join() ||
          analyzedCjsSource(own.cjs, record.cjs) !== text
        )
          differ.push(`${path}: another analysis`);
      }
      expect(differ).toEqual([]);
      // The rows that tell records apart: rewritten texts, ES module verdicts, analyses that throw.
      expect(counts.modules).toBe(4543);
      // One routing pass (ADR-0641): only `Function`, `import()` and `eval` sites are edited.
      expect(counts.rewritten).toBe(33);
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
      expect(loaded.length).toBe(800);
      const all = files(index);
      const missing = loaded.filter((p) => {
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
});
