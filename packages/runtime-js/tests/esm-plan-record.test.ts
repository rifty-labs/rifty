/**
 * ADR-0631: a plan that crossed a store as text renders what the transform returns, over every
 * module the transform golden covers (reference bodies included), rows with Function-routing edits, and pnpm 11.5.2's two large bundles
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
import { collectRoutingEdits } from '../src/module-loader/function-construct-sites.ts';
import { REFERENCE_BODIES, REFERENCE_IMPORTS } from './fixtures/esm-reference-bodies.ts';

const PNPM_DIST = '../../../tests/node_modules/pnpm/dist/';

/** `Function` sites the loader routes: the routing pass's own edits (producer 1). */
const GUARDED = [
  "export const f = new Function('return 1');",
  "const F = globalThis.Function; export const g = (b) => Function('a', b) ?? F;",
];

/** The loader's routing pass (`cachedTransformEsm`). */
const route = (source: string, program: unknown, functionConstructor: string) =>
  /\bFunction\b/.test(source)
    ? collectRoutingEdits(program, { functionConstructor, sloppy: false })
    : [];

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
  let functionHelper = '';
  // Every module here transforms: a throw is a red, never a skipped row.
  const direct = transformEsm(
    source,
    id,
    mark,
    (program, names) => {
      functionHelper = names.sameLength('Function'.length);
      return route(source, program, functionHelper);
    },
    (planned) => {
      plan = planned;
    },
  );
  if (plan === undefined) throw new Error(`${id}: no plan`);
  const record = { plan, functionHelper };
  const back = decodeEsmPlanRecord(encodeEsmPlanRecord(record));
  expect(back, id).toStrictEqual(record);
  expect(renderEsmTransform(source, (back as typeof record).plan), id).toStrictEqual(direct);
}

describe('ESM plan record (ADR-0631)', () => {
  const all = modules();
  it('covers Function-routing edits and pnpm', () => {
    let guarded = 0;
    for (const id of ['/guarded/0.mjs', '/guarded/1.mjs']) {
      transformEsm(all.get(id) as string, id, true, (program, names) => {
        const edits = route(all.get(id) as string, program, names.sameLength(8));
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
        functionHelper: 'f',
      }),
    ) as unknown[];
    const lists = good[3] as unknown[];
    const withLists = (changed: unknown[]) => [...good.slice(0, 3), changed, ...good.slice(4)];
    const variants: unknown[] = [
      'not json',
      '{}',
      '[]',
      [...good.slice(0, 8)],
      [[[], [], [], []], ...good.slice(1)],
      [[[[0, 1]], [], [], [], []], ...good.slice(1)],
      [[[[-1, 1, 'x']], [], [], [], []], ...good.slice(1)],
      [[[[0.5, 1, 'x']], [], [], [], []], ...good.slice(1)],
      [[[[0, 9007199254740992, 'x']], [], [], [], []], ...good.slice(1)],
      [[[[0, 1, 'x', -1]], [], [], [], []], ...good.slice(1)],
      [[[[0, 1, 'x', 1, 'bad']], [], [], [], []], ...good.slice(1)],
      [[[[0, 1, 'x', 'y', 2]], [], [], [], []], ...good.slice(1)],
      [[[[0, 1, 'x', 'y', 1, 'extra']], [], [], [], []], ...good.slice(1)],
      [...good.slice(0, 1), [1], ...good.slice(2)],
      [...good.slice(0, 2), 'yes', ...good.slice(3)],
      // A record of another version: a list of the link's too few, one too many.
      withLists(lists.slice(0, -1)),
      withLists([...lists, []]),
      ...lists.map((_, at) => withLists(lists.with(at, [1]))),
      withLists(lists.with(1, [['only-one']])),
      withLists(lists.with(2, [['a', 'b']])),
      withLists(lists.with(3, [['a', 'b', 3]])),
      withLists(lists.with(4, [['a', 'b', 'c']])),
      [...good.slice(0, 6), ['a'], ...good.slice(7)],
      [...good.slice(0, 7), 3, ...good.slice(8)],
      [...good.slice(0, 8), ['a']],
      [...good.slice(0, 8), ['a', 'b', 'c']],
    ];
    for (const variant of variants)
      expect(
        decodeEsmPlanRecord(typeof variant === 'string' ? variant : JSON.stringify(variant)),
      ).toBeNull();
  });

  it('decodes cleanly and rejects malformed records under Object.prototype / Array.prototype / Set.prototype pollution', () => {
    const source = [
      "import def, { a as aLocal } from './dep.mjs';",
      "import * as ns from './ns.mjs';",
      "export { a as reA } from './dep.mjs';",
      "export * as reNs from './ns.mjs';",
      "export * from './star.mjs';",
      'export const sum = def + aLocal + ns.x;',
      'export const f = await Promise.resolve(sum);',
    ].join('\n');
    let plan: EsmTransformPlan | undefined;
    transformEsm(source, '/polluted.mjs', true, undefined, (p) => {
      plan = p;
    });
    const record = { plan: plan as EsmTransformPlan, functionHelper: '__fn' };
    const encoded = encodeEsmPlanRecord(record);

    const objProto = Object.prototype as Record<string, unknown>;
    const arrProto = Array.prototype as unknown as Record<string | symbol, unknown>;
    const origPush = Array.prototype.push;
    const origMap = Array.prototype.map;
    const origForEach = Array.prototype.forEach;
    const origIter = Array.prototype[Symbol.iterator];
    const origSetAdd = Set.prototype.add;
    const origIsSafeInteger = Number.isSafeInteger;
    const origIsArray = Array.isArray;
    const origJsonParse = JSON.parse;
    const trap = (): never => {
      throw new Error('polluted prototype invoked');
    };
    const pollutedObjKeys = [
      '0',
      'start',
      'end',
      'text',
      'open',
      'close',
      'read',
      'call',
      'value',
      'local',
      'exported',
      'specifier',
      'imported',
      'dynamicImport',
    ];
    let decoded: ReturnType<typeof decodeEsmPlanRecord>;
    let malformed: ReturnType<typeof decodeEsmPlanRecord>;
    try {
      const desc = Object.assign(Object.create(null), {
        configurable: true,
        get: trap,
        set: trap,
      }) as PropertyDescriptor;
      for (let i = 0; i < pollutedObjKeys.length; i++) {
        Object.defineProperty(objProto, pollutedObjKeys[i] as string, desc);
      }
      Object.defineProperty(arrProto, '0', desc);
      Array.prototype.push = trap;
      Array.prototype.map = trap;
      Array.prototype.forEach = trap;
      Array.prototype[Symbol.iterator] = trap;
      Set.prototype.add = trap;
      Number.isSafeInteger = trap;
      Array.isArray = trap;
      JSON.parse = trap;
      decoded = decodeEsmPlanRecord(encoded);
      malformed = decodeEsmPlanRecord(
        '[[[[0,1,"x","y",2]],[],[],[],[]],[],false,[[],[],[],[],[],[]],"",false,[],"",[]]',
      );
    } finally {
      Array.prototype[Symbol.iterator] = origIter;
      Array.prototype.push = origPush;
      Array.prototype.map = origMap;
      Array.prototype.forEach = origForEach;
      Set.prototype.add = origSetAdd;
      Number.isSafeInteger = origIsSafeInteger;
      Array.isArray = origIsArray;
      JSON.parse = origJsonParse;
      Reflect.deleteProperty(arrProto, '0');
      for (let i = 0; i < pollutedObjKeys.length; i++) {
        Reflect.deleteProperty(objProto, pollutedObjKeys[i] as string);
      }
    }
    expect(decoded).toStrictEqual(record);
    expect(malformed).toBeNull();
  });
});
