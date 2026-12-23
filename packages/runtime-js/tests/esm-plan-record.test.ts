/**
 * ADR-0631: a plan that crossed a store as text renders what the transform returns, over every
 * module the transform golden covers (reference bodies included), rows with guard edits, and pnpm 11.5.2's two large bundles
 * (`tests/node_modules/pnpm`, the version the epic runs). Both top-level-await markings.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unsettledTlaPrograms } from '../../../tests/browser-unit/fixtures/unsettled-tla-programs.ts';
import asiCase from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-asi.case.ts';
import { corpusFiles } from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-corpus-files.ts';
import { CORPUS } from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-corpus.ts';
import {
  type EsmTransformPlan,
  renderEsmTransform,
  transformEsm,
} from '../src/module-loader/esm-ast.ts';
import { decodeEsmPlanRecord, encodeEsmPlanRecord } from '../src/module-loader/esm-plan-record.ts';
import { ROWS } from '../src/module-loader/esm-unsettled-report-rows.test-fixture.ts';
import { collectEsmFunctionRoutingEdits } from '../src/module-loader/esm.ts';
import { REFERENCE_BODIES, REFERENCE_IMPORTS } from './fixtures/esm-reference-bodies.ts';

const PNPM_DIST = '../../../tests/node_modules/pnpm/dist/';

/** Global writes by computed key: the routing guard's own edits (producer 1). */
const GUARDED = [
  "const k = 'a' + 1; globalThis[k] = 1; global[k + 'b'] = 2; export { k };",
  'export const f = (o, key) => { globalThis[key] = o; Reflect.set(globalThis, key, o); };',
];

function modules(): Map<string, string> {
  const out = new Map<string, string>();
  const add = (prefix: string, files: Readonly<Record<string, string>>) => {
    for (const [name, source] of Object.entries(files))
      if (name.endsWith('.mjs')) out.set(`/${prefix}/${name}`, source);
  };
  const corpus = corpusFiles(CORPUS);
  add('corpus', { ...corpus.files, 'entry.mjs': corpus.mjsEntry });
  add('asi', { ...(asiCase.setup?.files ?? {}), 'main.mjs': asiCase.code });
  for (const row of ROWS) add(`unsettled/${row.name}`, row.files);
  for (const program of unsettledTlaPrograms) add(`programs/${program.name}`, program.files);
  REFERENCE_BODIES.forEach((body, i) =>
    out.set(`/reference-bodies/body-${i}.mjs`, REFERENCE_IMPORTS + body),
  );
  GUARDED.forEach((source, i) => out.set(`/guarded/${i}.mjs`, source));
  for (const file of ['pnpm.mjs', 'worker.js'])
    out.set(`/pnpm/${file}`, readFileSync(new URL(`${PNPM_DIST}${file}`, import.meta.url), 'utf8'));
  return out;
}

function roundTrip(source: string, id: string, mark: boolean): void {
  let plan: EsmTransformPlan | undefined;
  let globalKeyCheck = '';
  let functionHelper = '';
  // Every module here transforms: a throw is a red, never a skipped row.
  const direct = transformEsm(
    source,
    id,
    mark,
    (program, names) => {
      globalKeyCheck = names.unique('__riftyGlobalKey');
      functionHelper = names.sameLength('Function'.length);
      return collectEsmFunctionRoutingEdits(source, program, id, globalKeyCheck, functionHelper);
    },
    (planned) => {
      plan = planned;
    },
  );
  if (plan === undefined) throw new Error(`${id}: no plan`);
  const record = { plan, globalKeyCheck, functionHelper };
  const back = decodeEsmPlanRecord(encodeEsmPlanRecord(record));
  expect(back, id).toStrictEqual(record);
  expect(renderEsmTransform(source, (back as typeof record).plan), id).toStrictEqual(direct);
}

describe('ESM plan record (ADR-0631)', () => {
  const all = modules();
  it('covers guard edits and pnpm', () => {
    let guarded = 0;
    for (const id of ['/guarded/0.mjs', '/guarded/1.mjs']) {
      transformEsm(all.get(id) as string, id, true, (program, names) => {
        const edits = collectEsmFunctionRoutingEdits(
          all.get(id) as string,
          program,
          id,
          names.unique('__riftyGlobalKey'),
          names.sameLength(8),
        );
        guarded += edits.length;
        return edits;
      });
    }
    expect(guarded).toBeGreaterThan(0);
    expect(all.get('/pnpm/pnpm.mjs')?.length).toBeGreaterThan(11_000_000);
  });
  it('renders what the transform returns, every module, both markings', () => {
    for (const [id, source] of all) {
      roundTrip(source, id, true);
      roundTrip(source, id, false);
    }
  }, 300_000);
  it('refuses what this code did not write: a miss, never a throw', () => {
    const [, source] = [...all][0] as [string, string];
    let plan: EsmTransformPlan | undefined;
    transformEsm(source, '/x.mjs', true, undefined, (p) => {
      plan = p;
    });
    const good = JSON.parse(
      encodeEsmPlanRecord({
        plan: plan as EsmTransformPlan,
        globalKeyCheck: 'k',
        functionHelper: 'f',
      }),
    ) as unknown[];
    const variants: unknown[] = [
      'not json',
      '{}',
      '[]',
      [...good.slice(0, 8)],
      [[[], [], []], ...good.slice(1)],
      [[[[0, 1]], [], [], []], ...good.slice(1)],
      [[[[-1, 1, 'x']], [], [], []], ...good.slice(1)],
      [[[[0, 1, 'x', 2]], [], [], []], ...good.slice(1)],
      [...good.slice(0, 1), [1], ...good.slice(2)],
      [...good.slice(0, 2), 'yes', ...good.slice(3)],
      [...good.slice(0, 3), [[], [], [], [], [], []], ...good.slice(4)],
      [...good.slice(0, 6), ['a'], ...good.slice(7)],
      [...good.slice(0, 8), 3],
    ];
    for (const variant of variants)
      expect(
        decodeEsmPlanRecord(typeof variant === 'string' ? variant : JSON.stringify(variant)),
      ).toBeNull();
  });
});
