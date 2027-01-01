import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Chain, FORMS, type First, chains } from './fixtures/optional-script-gap-chains.ts';
import {
  type End,
  type Files,
  type Rifty,
  besideNpm,
  digest,
} from './fixtures/optional-script-gap.ts';
/**
 * No COI, an install whose script meets a gap (`NotImplementedError`), and the commands after it, beside
 * npm 11.21.3. As it is now, declared (compat package-tooling.md): the gap undoes the whole install, loud,
 * an optional package's too, which npm drops; so each command starts from npm's tree or none, and one that
 * ends 0 leaves npm's.
 *
 * The acceptance of a change that lets the install go on (docs/backlog/npm-client/optional-script-gap-undoes-install.md):
 * it changes `undone` below, never `npm’s tree`, and its full run against main stays at 0 for both measures.
 * All rows, about 15 min a side:
 *   RIFTY_GAP_CHAINS_OUT=/tmp/main pnpm test:no-coi no-coi-optional-script-gap-chains    # on main's source
 *   RIFTY_GAP_CHAINS_MAIN=/tmp/main pnpm test:no-coi no-coi-optional-script-gap-chains   # on the change
 */
import { expect, test } from './fixtures/test.ts';

const { RIFTY_GAP_CHAINS_OUT: OUT, RIFTY_GAP_CHAINS_MAIN: MAIN } = process.env;
const GAP = {
  ...{ status: 'failed', exitCode: null },
  error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
};

/** What the project holds, but for the marks of scripts that ran. */
const held = (files: Files) =>
  digest(Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('ran-'))));
const isSame = (one: Files, other: Files) =>
  JSON.stringify(held(one)) === JSON.stringify(held(other));
const isGreen = ({ status, exitCode }: End) => status === 'exited' && exitCode === 0;

const all = Object.keys(FORMS);
const PARTS = 5;
const groups: readonly (readonly [name: string, rows: readonly Chain[]])[] =
  OUT || MAIN
    ? (['install', 'ci', 'program'] satisfies First[]).flatMap((first) =>
        Array.from({ length: PARTS }, (_, part) => {
          const forms = all.filter((_form, index) => index % PARTS === part);
          return [`${first}, part ${part + 1}`, chains(first, forms)] as const;
        }),
      )
    : [
        ['some', chains('install', all, ['uninstall the gaps', 'ignore-scripts, install'])],
        ['program', chains('program', ['optional, own'], ['nothing'])],
      ];

for (const [name, rows] of groups)
  test(`no-COI: an install a script’s gap ended, and the commands after it: ${name}`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Chromium transport');
    test.setTimeout(600_000);
    const byProgram = name.startsWith('program');
    const { npm, rifty } = await besideNpm(page, rows, { serviceWorker: byProgram });
    const file = (dir: string) => join(dir, `${name.replace(/\W+/g, '-')}.json`);
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(file(OUT), JSON.stringify(rifty));
    }
    const main = MAIN && (JSON.parse(readFileSync(file(MAIN), 'utf8')) as Record<string, Rifty>);
    for (const row of rows) {
      const [theirs, ours] = [npm[row.name]!, rifty[row.name]!];
      const { end, files, earlier } = ours;
      const label = `${row.name}\n${JSON.stringify({ npm: { ...theirs, files: Object.keys(theirs.files) }, rifty: { ends: [...ours.ends, end], files: Object.keys(files) } }, null, 2)}`;
      if (main) {
        const before = main[row.name]!;
        const isNpms = isSame(files, theirs.files);
        expect
          .soft(isSame(before.files, theirs.files) && !isNpms, `main has npm’s tree: ${label}`)
          .toBe(false);
        expect
          .soft(!isGreen(before.end) && isGreen(end) && !isNpms, `main is loud: ${label}`)
          .toBe(false);
      }
      if (row.meetsFirst) expect.soft([...ours.ends, end][0], `first: ${label}`).toMatchObject(GAP);
      // An install a program starts says nothing of it: npm has the package, here it is gone.
      if (row.name === 'optional, own | program | nothing') {
        const at = 'node_modules/gap-node-passes/package.json';
        expect.soft([at in theirs.files, at in files], label).toEqual([true, false]);
        expect.soft(end, label).toMatchObject({ status: 'exited', exitCode: 0, stderr: '' });
        expect.soft(files['node_modules/plain/package.json'], label).toBeDefined();
      }
      if (byProgram) continue;
      if (row.isGapGone) expect.soft(isGreen(end), `green: ${label}`).toBe(true);
      if (isGreen(end)) {
        if (!row.isUpgradeUndone)
          expect.soft(held(files), `npm’s tree: ${label}`).toEqual(
            held({
              ...theirs.files,
              ...(row.npmDrops && { [row.npmDrops]: files[row.npmDrops]! }),
            }),
          );
        if (row.npmDrops) {
          expect.soft(theirs.files[row.npmDrops], `npm drops it: ${label}`).toBeUndefined();
          expect.soft(files[row.npmDrops], `it stays: ${label}`).toContain("console.log('plain')");
        }
        // Of the packages that are there; npm's first install ran them, here it was undone.
        const unrun = Object.keys(theirs.files).filter((path) => {
          const [, of] = /^ran-(.+)-\w+$/.exec(path) ?? [];
          const isThere = Object.keys(files).some((at) =>
            at.endsWith(`node_modules/${of}/package.json`),
          );
          return of !== undefined && isThere && !(path in files);
        });
        if (![...row.before!, row.line].some((line) => line.includes('--ignore-scripts')))
          expect.soft(unrun, `scripts ran: ${label}`).toEqual([]);
      } else if (end.status === 'failed') {
        expect.soft(end, `the gap: ${label}`).toMatchObject(GAP);
        // `npm ci` empties node_modules first, as npm's.
        if (!row.line.startsWith('npm ci'))
          expect.soft(held(files), `undone: ${label}`).toEqual(held(earlier));
      } else {
        // `npm update` is refused by name; `npm ci` after an undone first install has no lock.
        expect.soft(row.line, `refused: ${label}`).toMatch(/^npm (update|ci) /);
      }
    }
  });
