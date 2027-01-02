import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  OUTPUT_KINDS,
  type OutputKind,
} from '../../packages/runtime-js/src/builtins/child_process-output-kind.ts';
import { DECLARED, MAIN } from './fixtures/same-realm-non-pipe-main.ts';
import { type Answers, bothSides } from './fixtures/same-realm-parent.ts';

// B44 changed how a same-realm child's output reaches a parent that reads it through 'pipe'
// (`same-realm-pipe-exit-output.spec.ts`). Every other sink stays `main`'s, word for word: its part of each answer is
// `main`'s (`fixtures/same-realm-non-pipe-main.ts`). Where `main` is not Node's, the row is a declared loss
// (compat `process.md`, same-realm `node` file children): an inherited output, a file, another child's stdin still
// lose what the child wrote before an end in its first turn. A 'pipe' beside it (`mixed`, `channel`) answers as Node.
const PARENT = readFileSync(
  new URL('./fixtures/same-realm-non-pipe-parent.cjs', import.meta.url),
  'utf8',
);

/** Every kind of output rifty tells apart but 'pipe', by the rows that ask it: a kind without rows is red. */
const SWEPT: Record<Exclude<OutputKind, 'pipe'>, RegExp> = {
  inherited: /^inherited: /u,
  file: /^file: |^mixed: .*file/u,
  stream: /^stream: |^mixed: .*another child's stdin/u,
  ignore: /^ignore: /u,
};

const answers = (side: Answers) =>
  Object.fromEntries(
    Object.entries(side).map(([row, seen]) => {
      const all = Object.keys(JSON.parse(seen) as Record<string, number>).map(
        (a) => JSON.parse(a) as unknown,
      );
      return [row, all];
    }),
  );

test('a same-realm child whose output is not a pipe its parent reads gives what it gave on main', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const sides = await bothSides(page, {}, PARENT);
  const node = answers(sides.node);
  const rifty = answers(sides.rifty);
  expect(Object.keys(rifty).sort()).toEqual(Object.keys(MAIN).sort());
  expect(Object.keys(SWEPT).sort()).toEqual(OUTPUT_KINDS.filter((kind) => kind !== 'pipe').sort());
  for (const [kind, rows] of Object.entries(SWEPT))
    expect(Object.keys(MAIN).filter((row) => rows.test(row)).length, kind).toBeGreaterThan(5);

  const mainPart = (all: unknown[]) =>
    all.map((a) =>
      a && typeof a === 'object' && !Array.isArray(a) ? (a as { main: unknown }).main : a,
    );
  const pipePart = (all: unknown[]) => all.map((a) => (a as { pipe?: unknown }).pipe);
  // Each run of each row: `main`'s.
  expect(
    Object.fromEntries(Object.entries(rifty).map(([row, all]) => [row, mainPart(all)])),
  ).toEqual(Object.fromEntries(Object.entries(MAIN).map(([row, answer]) => [row, [answer]])));
  // A 'pipe' beside it: Node's.
  expect(
    Object.fromEntries(Object.entries(rifty).map(([row, all]) => [row, pipePart(all)])),
  ).toEqual(Object.fromEntries(Object.entries(node).map(([row, all]) => [row, pipePart(all)])));
  // Which of them are not Node's: the declared ones, no more, no less.
  const notNode = Object.keys(MAIN).filter(
    (row) => JSON.stringify(mainPart(node[row] ?? [])) !== JSON.stringify([MAIN[row]]),
  );
  expect(notNode.sort()).toEqual([...DECLARED].sort());
});
