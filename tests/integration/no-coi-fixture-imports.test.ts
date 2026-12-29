import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

/**
 * The no-COI compositions under `tests/no-coi/fixtures/` (worker, SW and page modules: `no-coi-*`,
 * `sdk-*`) compose from package specifiers only, as a host on published packages does (map item 7):
 * no relative import of a package's `src`. Allowed only stock's stage modules a fixture spreads to
 * change one part: they are stock's composition, not a part, and no entry exports them. And stock's
 * Worker from sources (`?source`), for a fixture that patches a source class: its specifier answers
 * with the built Worker, which has its own (#1904).
 */
const ALLOWED = new Set([
  'packages/workbench/src/workers/no-coi-child-entry.ts',
  'packages/workbench/src/workers/no-coi-owner-program.ts',
  'packages/workbench/src/workers/no-coi-toolchain-worker.ts?source',
]);
const DIR = 'tests/no-coi/fixtures';
/** Any quoted path, whatever takes it: `from`, `import()` with or without a comment, `new URL`. */
const QUOTED = /(['"`])([^'"`\n]+)\1/gu;

it('no composition fixture imports a package source by path', () => {
  const found = readdirSync(DIR)
    .filter((name) => /^(?:no-coi|sdk)-.*\.[cm]?[jt]s$/u.test(name))
    .flatMap((name) =>
      [...readFileSync(`${DIR}/${name}`, 'utf8').matchAll(QUOTED)]
        .map(
          ([, , specifier]) => /(?:\.\.\/)+(packages\/[^/]+\/src\/.+)$/u.exec(specifier ?? '')?.[1],
        )
        .filter((path): path is string => path !== undefined && !ALLOWED.has(path))
        .map((path) => `${name}: ${path}`),
    );
  expect(found).toEqual([]);
});

it('no composition fixture writes its own Worker dispatch', () => {
  // The storage mark is the dispatch's (`startNoCoiWorker`): a fixture that sets it copies the
  // dispatch, and drifts from stock's (it got no `SharedArrayBuffer`).
  const found = readdirSync(DIR)
    .filter((name) => /^(?:no-coi|sdk)-.*\.[cm]?[jt]s$/u.test(name))
    .filter((name) =>
      readFileSync(`${DIR}/${name}`, 'utf8').includes('rifty.runtime-js.sandbox-toolchain.v1'),
    );
  expect(found).toEqual([]);
});

it('reads the fixtures it judges', () => {
  // Not vacuous: the set's modules are among them, and the pattern sees their imports.
  const start = readFileSync(`${DIR}/no-coi-frontend-build-start.ts`, 'utf8');
  expect([...start.matchAll(QUOTED)].map(([, , specifier]) => specifier)).toContain(
    '@riftydev/workbench/internal/no-coi/worker',
  );
});
