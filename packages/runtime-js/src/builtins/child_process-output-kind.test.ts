import { expect, it } from 'vitest';
import { OUTPUT_KINDS, type OutputKind, outputWay } from './child_process-output-kind.ts';
import { PIPE, TTY, isFileOutput } from './stdio-fd-source.ts';

// Each kind by name: a new one does not compile here, and the browser sweep (`same-realm-output-kinds.spec.ts`) asks for its rows.
const WAYS: Record<OutputKind, { now: boolean; ordered: boolean }> = {
  pipe: { now: true, ordered: true },
  fd: { now: true, ordered: true },
  stream: { now: true, ordered: true },
  file: { now: true, ordered: false },
  ignore: { now: false, ordered: false },
  unknown: { now: false, ordered: false },
};

it('puts in order only what passes through the parent, and writes a file at once', () => {
  expect(Object.fromEntries(OUTPUT_KINDS.map((kind) => [kind, outputWay(kind)]))).toEqual(WAYS);
});

it('treats a kind nobody named as one not known: unordered, in a turn of the parent', () => {
  expect(outputWay('a kind to come' as OutputKind)).toEqual(WAYS.unknown);
});

it('calls an output a file only when told so, and not known when the realm was told so', () => {
  const on = (source: object) => isFileOutput({ closed: false, write() {}, close() {}, ...source });
  expect(on({ on: ['/x', 1] })).toBe(true);
  expect([PIPE, TTY, '/dev/null', undefined].map((to) => on({ on: to }))).toEqual([
    false,
    false,
    false,
    false,
  ]);
  expect(on({ on: 0 })).toBe(undefined);
  // A same-realm child's `stdio` said it: an unlinked file has no path, and is one.
  expect([on({ on: 0, file: true }), on({ on: 0, file: false })]).toEqual([true, false]);
});
