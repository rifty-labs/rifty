/**
 * The ES module transform's output over the import-binding corpus, the top-level-await rows and
 * one module per import-reference rewrite site, hashed per module: a change to it shows in the snapshot diff, by module. Recorded on `main`
 * 6bfbb30 before the edit model (`esm-edits.ts`); `vitest -u` re-records an intended change.
 * A hash hides the output: a re-record's PR lists each changed module with its `transformEsm`
 * output before and after (base vs head), and why.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { type WorkerGlobalState, describe, expect, it } from 'vitest';
import { unsettledTlaPrograms } from '../../../tests/browser-unit/fixtures/unsettled-tla-programs.ts';
import asiCase from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-asi.case.ts';
import { corpusFiles } from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-corpus-files.ts';
import { CORPUS } from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-corpus.ts';
import { transformEsm } from '../src/module-loader/esm-ast.ts';
import { ROWS } from '../src/module-loader/esm-unsettled-report-rows.test-fixture.ts';

const REFERENCE_IMPORTS = `import x, { y, 'z w' as z, __proto__ } from './a.mjs';\nimport * as n from './b.mjs';\n`;

/** One body per import-reference rewrite site: reads, every write form, shorthands, calls, meta. */
const REFERENCE_BODIES = [
  'x; y; z; n; x.p; n.y; x[y]; `${x}`; x?.p; typeof x;',
  'a = x\nx\n(y)\n[z]',
  "x = 1; x += 1; x++; --y; x &&= 1; x ||= 1; x ??= 1; n = 1; n++; n += '';",
  '[x, ...y] = []; ({ x, y = 1, k: z, ...n } = {}); [x = y] = []; ({ x = () => x } = {});',
  'for (x of []); for (y in {}); for ([x] of []); for ({ y } of []);',
  '({ x, y, __proto__ }); ({ [x]: y, x() {}, get y() { return z; } });',
  'x(); x`t`; x?.(); new x(); (x)(); n.y(); y?.p(); eval(x); eval(`${y}`);',
  'import.meta.url; import(x); import(`./${y}.mjs`);',
  'class C extends x { [y] = z; static { x; } m(a = x) { return y; } }',
  'export default x++;',
  'export default (0, x = class {});',
  'export const f = () => x++\nexport function g() { return y = z; }\nexport class K { s = x; }',
  'export { x, y as yy, n };\nexport * from "./c.mjs";\nexport { q } from "./d.mjs";\nx;',
  'await x; for await (const a of [x]) y += await 0; await (x = y);',
  'function f(a = x, { b = y } = z) { var x; return a + b; } let w = () => ({ x } = {});',
  'switch (x) { case y: z++; } try { x = 1; } catch ({ y = x }) { z = y; }',
];

/** Modules by snapshot group: the corpus per import kind (its shared modules apart), the rest. */
function groups(): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  // c-* modules pack hundreds of cases each. Bound the synchronous transform work
  // per test without splitting a module or changing its filename in transformEsm.
  const chunks = new Map<string, number>();
  const add = (group: string, prefix: string, files: Readonly<Record<string, string>>) => {
    for (const [name, source] of Object.entries(files)) {
      if (!name.endsWith('.mjs')) continue;
      let g = group === 'corpus' ? `corpus-${KIND.exec(name)?.[1] ?? 'shared'}` : group;
      if (group === 'corpus' && name.startsWith('c-')) {
        const index = chunks.get(g) ?? 0;
        chunks.set(g, index + 1);
        g += `-chunks-${Math.floor(index / 16)}`;
      }
      if (!out.has(g)) out.set(g, new Map());
      out.get(g)?.set(`${prefix}${name}`, source);
    }
  };
  const corpus = corpusFiles(CORPUS);
  add('corpus', '', { ...corpus.files, 'entry.mjs': corpus.mjsEntry });
  add('asi', '', { ...(asiCase.setup?.files ?? {}), 'main.mjs': asiCase.code });
  for (const row of ROWS) add('unsettled-report', `${row.name}/`, row.files);
  for (const program of unsettledTlaPrograms)
    add('unsettled-programs', `${program.name}/`, program.files);
  REFERENCE_BODIES.forEach((body, i) =>
    add('reference-bodies', '', { [`body-${i}.mjs`]: REFERENCE_IMPORTS + body }),
  );
  return out;
}
const KIND = /-(named|default|namespace|aliased)[-.]/;

/** Everything the transform returns, marked and (with a top-level await) unmarked, or its throw. */
function outcome(source: string, id: string): string {
  const run = (mark: boolean) => {
    try {
      const r = transformEsm(source, id, mark);
      const explicitNames = [...r.linkedExports.explicitNames];
      return { ...r, linkedExports: { ...r.linkedExports, explicitNames } };
    } catch (err) {
      return { throws: String(err) };
    }
  };
  const marked = run(true);
  const runs =
    'hasTopLevelAwait' in marked && marked.hasTopLevelAwait ? [marked, run(false)] : [marked];
  return createHash('sha256').update(JSON.stringify(runs)).digest('hex').slice(0, 20);
}

// Each import kind is ~9M source characters, whether 80 modules or 6,304 (#785).
// Bound the work per test by source size, keeping each module whole.
function batches(modules: Map<string, string>) {
  const parts: [string, string][][] = [];
  let size = 0;
  let part: [string, string][] = [];
  for (const entry of modules) {
    if (part.length && size + entry[1].length > 1_000_000) {
      parts.push(part);
      part = [];
      size = 0;
    }
    part.push(entry);
    size += entry[1].length;
  }
  return [...parts, part];
}

describe('ES module transform output', () => {
  // Vitest writes file snapshots whole. Only an explicit -u records the group in one go.
  const { config } = (globalThis as typeof globalThis & { __vitest_worker__: WorkerGlobalState })
    .__vitest_worker__;
  const snapshots = groups();
  for (const [group, modules] of snapshots) {
    const title = `is the recorded one, module by module: ${group}`;
    const path = `./__snapshots__/esm-transform-golden/${group}.json`;
    const parts = batches(modules);
    if (parts.length === 1 || config.snapshotOptions.updateSnapshot === 'all') {
      it(title, async () => {
        const hashes: Record<string, string> = {};
        for (const [name, source] of modules) hashes[name] = outcome(source, `/work/${name}`);
        await expect(`${JSON.stringify(hashes, null, 2)}\n`).toMatchFileSnapshot(path);
      });
      continue;
    }

    const raw = readFileSync(new URL(path, import.meta.url), 'utf8');
    const recorded: Record<string, string> = JSON.parse(raw);
    it(`${title} (module list)`, () => {
      expect(parts.flat().map(([name]) => name)).toEqual([...modules.keys()]);
      expect(Object.keys(recorded)).toEqual([...modules.keys()]);
      expect(`${JSON.stringify(recorded, null, 2)}\n`).toBe(raw);
    });
    parts.forEach((part, i) => {
      it(`${title} (${i + 1}/${parts.length})`, () => {
        for (const [name, source] of part)
          expect(outcome(source, `/work/${name}`), name).toBe(recorded[name]);
      });
    });
  }
  it('accounts for every recorded group', () => {
    const dir = new URL('./__snapshots__/esm-transform-golden/', import.meta.url);
    expect(readdirSync(dir).sort()).toEqual([...snapshots.keys()].map((g) => `${g}.json`).sort());
  });
});
