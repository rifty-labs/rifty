import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Chain, FORMS, type First, chains } from './fixtures/optional-script-gap-chains.ts';
import { type Files, type Rifty, besideNpm, digest } from './fixtures/optional-script-gap.ts';
/**
 * No COI, the commands after an install whose script met a gap, beside npm 11.21.3: no later command may end
 * 0 over a tree that is not npm's, and where a gap undoes the install (a package in another's tarball, a
 * linked directory: neither has an archive of its own) a red command leaves the project as it found it.
 *
 * The rows here are a few of each form. All of them, and against main (one command ends loud there and
 * silent here, or main's tree is npm's and ours is not), about 7 min a side:
 *   F="packages/workbench/src/workers/no-coi-project-command.ts packages/workbench/src/glue/run-nested-shell-command.ts"
 *   git checkout origin/main -- $F
 *   RIFTY_GAP_CHAINS_OUT=/tmp/main pnpm test:no-coi no-coi-optional-script-gap-chains
 *   git checkout HEAD -- $F
 *   RIFTY_GAP_CHAINS_MAIN=/tmp/main pnpm test:no-coi no-coi-optional-script-gap-chains
 */
import { expect, test } from './fixtures/test.ts';

const { RIFTY_GAP_CHAINS_OUT: OUT, RIFTY_GAP_CHAINS_MAIN: MAIN } = process.env;
const STAMP = 'node_modules/.rifty-install-stamp.json';

/** What the project holds, but for the marks of scripts that ran. */
const held = (files: Files) =>
  digest(Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('ran-'))));
const isGreen = ({ end }: Rifty) => end.status === 'exited' && end.exitCode === 0;
/** rifty's own record of the install, without its count of writes. */
const stamp = ({ files }: Rifty) => files[STAMP]?.replace(/"epoch":\s*"[^"]*",?/, '');
/** What the caller gets; the time an install took left out. */
const told = ({ end: { status, exitCode, stdout, stderr, error } }: Rifty) => ({
  ...{ status, exitCode, stderr, error },
  stdout: stdout.replace(/in \d+ms/g, 'in ms'),
});

const some = ['install', 'uninstall the gaps', 'ignore-scripts, install'];
const all = Object.keys(FORMS);
const groups: readonly (readonly [name: string, rows: readonly Chain[]])[] =
  OUT || MAIN
    ? (['install', 'ci', 'program'] satisfies First[]).flatMap((first) =>
        [0, 1, 2, 3].map(
          (part) =>
            [
              `${first}, part ${part + 1}`,
              chains(
                first,
                all.filter((_, index) => index % 4 === part),
              ),
            ] as const,
        ),
      )
    : [
        [
          'an archive of its own',
          chains(
            'install',
            all.filter((form) => !FORMS[form]!.undone),
            some,
          ),
        ],
        [
          'none',
          chains(
            'install',
            all.filter((form) => FORMS[form]!.undone),
            some,
          ),
        ],
      ];

for (const [name, rows] of groups)
  test(`no-COI: the commands after a script’s gap: ${name}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium transport');
    test.setTimeout(600_000);
    const byProgram = name.startsWith('program');
    const { npm, rifty } = await besideNpm(page, rows, { serviceWorker: byProgram });
    const file = (dir: string) => join(dir, `${name.replace(/\W+/g, '-')}.json`);
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(file(OUT), JSON.stringify(rifty));
      return;
    }
    const main = MAIN && (JSON.parse(readFileSync(file(MAIN), 'utf8')) as Record<string, Rifty>);
    for (const row of rows) {
      const [theirs, ours] = [npm[row.name]!, rifty[row.name]!];
      const label = `${row.name}\n${JSON.stringify({ npm: { ...theirs, files: Object.keys(theirs.files) }, rifty: { ...ours.end, files: Object.keys(ours.files) } }, null, 2)}`;
      const isNpms = JSON.stringify(held(ours.files)) === JSON.stringify(held(theirs.files));
      // An install a program started says nothing of a gap, as on main.
      if (isGreen(ours) && !byProgram && !row.upgradeUndone)
        expect.soft(held(ours.files), label).toEqual(held(theirs.files));
      // `npm ci` empties node_modules first, as npm's.
      if (row.undone && ours.end.status === 'failed' && !row.line.startsWith('npm ci'))
        expect.soft(held(ours.files), label).toEqual(held(ours.earlier!));
      if (!main) continue;
      const before = main[row.name]!;
      const wasNpms = JSON.stringify(held(before.files)) === JSON.stringify(held(theirs.files));
      expect.soft(wasNpms && !isNpms, `main has npm’s tree: ${label}`).toBe(false);
      expect
        .soft(!isGreen(before) && isGreen(ours) && !isNpms, `main is loud: ${label}`)
        .toBe(false);
      if (!row.undone) continue;
      expect.soft(digest(ours.files), `as main: ${label}`).toEqual(digest(before.files));
      expect.soft(stamp(ours), `as main: ${label}`).toEqual(stamp(before));
      expect.soft(told(ours), `as main: ${label}`).toEqual(told(before));
    }
  });
