import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Chain,
  FORMS,
  type First,
  GATED_FORMS,
  chains,
} from './fixtures/optional-script-gap-chains.ts';
import {
  type End,
  type Files,
  type Rifty,
  besideNpm,
  digest,
} from './fixtures/optional-script-gap.ts';
/**
 * No COI, an install whose script meets a gap (`NotImplementedError`), and the commands after it, beside
 * npm 11.21.3, which runs here too. Each row is one of
 *   npm’s      ends 0 over npm's tree;
 *   different  ends 0 over a tree that is not npm's, declared (`differs`: the paths, no more and no fewer, and which way);
 *   gap        ends with the gap, and the tree is as before the command, after `npm ci` without node_modules;
 *   refused    `npm update`; `npm ci` without a lock, or with one npm refuses too (`npmCode`).
 * All but the first, and what npm refuses too, are what `main` has and npm has not: red when it goes. Then the row is `npm’s`, and the
 * words of docs/public/compat/package-tooling.md and the record go with it.
 *
 * The acceptance of a change that lets the install go on (docs/backlog/npm-client/optional-script-gap-undoes-install.md):
 * its full run against main stays at 0 for both measures. All rows, about half an hour a side:
 *   RIFTY_GAP_CHAINS_OUT=/tmp/main pnpm test:no-coi no-coi-optional-script-gap-chains    # on main's source
 *   RIFTY_GAP_CHAINS_MAIN=/tmp/main pnpm test:no-coi no-coi-optional-script-gap-chains   # on the change
 */
import { expect, test } from './fixtures/test.ts';

const { RIFTY_GAP_CHAINS_OUT: OUT, RIFTY_GAP_CHAINS_MAIN: MAIN } = process.env;
const GAP = {
  ...{ status: 'failed', exitCode: null },
  error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
};
const GREEN = { status: 'exited', exitCode: 0 };

/** What the project holds, but for the marks of scripts that ran. */
const held = (files: Files) =>
  digest(Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('ran-'))));
/** Where two trees differ: a package that one of them has not by its directory, else the file; `-` theirs
 * alone, `+` ours alone, `≠` both, not the same. */
function differing(ours: Files, theirs: Files): string[] {
  const [one, other] = [held(ours), held(theirs)];
  const paths = Object.keys({ ...one, ...other }).filter((path) => one[path] !== other[path]);
  return [
    ...new Set(
      paths.map((path) => {
        const dir = /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^./][^/]*(?=\/)/.exec(path)?.[0];
        const isThere = (tree: Files) => `${dir}/package.json` in tree;
        const whole = dir && isThere(ours) !== isThere(theirs) ? dir : undefined;
        const at = whole ? `${whole}/package.json` : path;
        return `${!(at in one) ? '-' : !(at in other) ? '+' : '≠'} ${whole ?? path}`;
      }),
    ),
  ].sort();
}
/** Scripts npm ran and rifty did not, of the packages that are there; npm's first install ran them, here
 * it was undone. A mark is `ran-<directory>-<event>`, `/` as `+`. */
function unrun(ours: Files, theirs: Files): string[] {
  return Object.keys(theirs).filter((path) => {
    const at = /^ran-(.+)-\w+$/.exec(path)?.[1]?.replaceAll('+', '/');
    if (at === undefined || path in ours) return false;
    return at.startsWith('libs/')
      ? `node_modules/${at.slice(5)}` in ours
      : `${at}/package.json` in ours;
  });
}
const isGreen = ({ status, exitCode }: End) => status === 'exited' && exitCode === 0;

const all = Object.keys(FORMS);
const PARTS = 6;
const groups: readonly (readonly [name: string, rows: readonly Chain[]])[] =
  OUT || MAIN
    ? (['install', 'ci', 'program'] satisfies First[]).flatMap((first) =>
        Array.from({ length: PARTS }, (_, part) => {
          const forms = all.filter((_form, index) => index % PARTS === part);
          return [`${first}, part ${part + 1}`, chains(first, forms)] as const;
        }),
      )
    : [
        [
          'some',
          [
            ...chains('install', GATED_FORMS, ['uninstall the gaps', 'ignore-scripts, install']),
            // `--ignore-scripts` after an undone install is no way round for a package that builds.
            ...chains('install', ['required, builds a file'], ['ignore-scripts, install']),
          ],
        ],
        [
          'program',
          [
            ...chains('program', ['optional, own'], ['nothing']),
            // Gone without a word, and no later install brings it back.
            ...chains('program', ['bundled optional, own'], ['install']),
            // Brought back, but not built.
            ...chains('program', ['optional, builds where there is no lock, own'], ['install']),
            // The command leads to the other package.
            ...chains('program', ['a command of two packages, own'], ['ignore-scripts']),
          ],
        ],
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
    const compared = new Set<string>();
    for (const row of rows) {
      const [theirs, ours] = [npm[row.name]!, rifty[row.name]!];
      const { end, files, earlier } = ours;
      const label = `${row.name}\n${JSON.stringify({ npm: { ...theirs, files: Object.keys(theirs.files) }, rifty: { ends: [...ours.ends, end], files: Object.keys(files) } }, null, 2)}`;
      const compare = (what: string, actual: unknown, expected: unknown) => {
        expect.soft(actual, `${what}: ${label}`).toEqual(expected);
        compared.add(row.name);
      };
      if (main) {
        const before = main[row.name]!;
        const isNpms = differing(files, theirs.files).length === 0;
        expect
          .soft(
            differing(before.files, theirs.files).length === 0 && !isNpms,
            `main has npm’s tree: ${label}`,
          )
          .toBe(false);
        expect
          .soft(!isGreen(before.end) && isGreen(end) && !isNpms, `main is loud: ${label}`)
          .toBe(false);
      }
      expect.soft(theirs.code, `npm: ${label}`).toBe(row.npmCode ?? 0);
      if (row.gapAt !== undefined)
        expect.soft([...ours.ends, end][row.gapAt], `meets the gap: ${label}`).toMatchObject(GAP);
      // The program's npm says nothing of the gap.
      if (row.isSilent)
        expect.soft(ours.ends[0] ?? end, `without a word: ${label}`).toMatchObject({
          ...GREEN,
          stderr: expect.not.stringMatching(/Not implemented|npm error/),
        });
      if (row.end === 'green') {
        expect.soft(end, `green: ${label}`).toMatchObject(GREEN);
        compare(
          row.differs ? 'different' : 'npm’s tree',
          differing(files, theirs.files),
          row.differs ?? [],
        );
        if (row.leads)
          expect
            .soft(files['node_modules/.bin/plain'], `leads to ${row.leads}: ${label}`)
            .toBe(`-> ${files[row.leads]}`);
        if (
          !row.differs &&
          ![...row.before!, row.line].some((line) => line.includes('--ignore-scripts'))
        )
          expect.soft(unrun(files, theirs.files), `scripts ran: ${label}`).toEqual([]);
      } else if (row.end === 'gap') {
        expect.soft(end, `the gap: ${label}`).toMatchObject(GAP);
        // `npm ci` empties node_modules first, as npm's.
        const kept = Object.entries(earlier).filter(
          ([path]) => !row.line.startsWith('npm ci') || !path.startsWith('node_modules/'),
        );
        compare('undone', held(files), held(Object.fromEntries(kept)));
      } else {
        expect.soft(end, `refused: ${label}`).toMatchObject({
          ...{ status: 'exited', exitCode: 1 },
          stderr: expect.stringMatching(
            row.line.startsWith('npm update')
              ? /^npm: Not implemented: npm\.update /
              : /^npm error code EUSAGE\n/,
          ),
        });
        compare('refused', held(files), held(earlier));
      }
    }
    expect(
      rows.map((row) => row.name).filter((row) => !compared.has(row)),
      'rows that compare no tree',
    ).toEqual([]);
  });
