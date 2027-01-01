import {
  DECLARED,
  FAILING,
  type Files,
  ROWS,
  type Row,
  besideNpm,
  digest,
} from './fixtures/optional-script-gap.ts';
/**
 * No COI, a package's install script reaches a declared gap. npm 11.21.3 beside: an optional package
 * goes and the install completes; the command then ends with the structured gap, as any gap does
 * (compat process.md). What the project holds after it is npm's, path by path and byte by byte.
 */
import { expect, test } from './fixtures/test.ts';

const GAP = { name: 'NotImplementedError', feature: 'worker_threads.Worker' };
const LOCKS = ['package-lock.json', 'node_modules/.package-lock.json'];

test('no-COI: an optional package whose install script reaches a gap leaves as with npm 11.21.3', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { npm, rifty } = await besideNpm(page, [...ROWS, ...DECLARED, ...FAILING]);
  const label = (row: Row) =>
    `${row.name}: ${row.line}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
  const locksOf = (files: Files) => LOCKS.map((path) => files[path] ?? null);

  // As npm, path by path; the gap then ends the command as every gap does.
  for (const row of ROWS) {
    const [theirs, ours] = [npm[row.name]!, rifty[row.name]!];
    expect.soft(theirs.code, label(row)).toBe(0);
    if (row.scriptless)
      expect.soft(ours.end, label(row)).toMatchObject({ status: 'exited', exitCode: 0 });
    else
      expect
        .soft(ours.end, label(row))
        .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
    expect.soft(digest(ours.files), label(row)).toEqual(digest(theirs.files));
    expect.soft(locksOf(ours.files), label(row)).toEqual(locksOf(theirs.files));
  }

  // Declared: the later script is refused (`no-coi.nodeAfterLiveExit`), its package is required.
  const after = DECLARED[0]!;
  expect.soft(npm[after.name]!.code, label(after)).toBe(0);
  expect.soft(npm[after.name]!.files['ran-scripted-postinstall'], label(after)).toBe('');
  expect
    .soft(rifty[after.name]!.end, label(after))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(rifty[after.name]!.end.stderr, label(after)).toContain('no-coi.nodeAfterLiveExit');
  expect
    .soft(Object.keys(rifty[after.name]!.files).sort(), label(after))
    .toEqual(['gap.js', 'package.json', 'ran-gap-install-install']);

  // Declared: rifty drops what the gap stopped; Node would have run it, npm keeps it.
  const passes = DECLARED[1]!;
  const kept = npm[passes.name]!.files;
  const record = JSON.parse(kept['node_modules/.package-lock.json']!);
  const { 'node_modules/gap-node-passes': dropped, ...left } = record.packages;
  expect.soft(npm[passes.name]!.code, label(passes)).toBe(0);
  expect.soft(dropped, label(passes)).toBeDefined();
  expect
    .soft(rifty[passes.name]!.end, label(passes))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(digest(rifty[passes.name]!.files), label(passes)).toEqual(
    digest({
      ...Object.fromEntries(
        Object.entries(kept).filter(([path]) => !path.startsWith('node_modules/gap-node-passes/')),
      ),
      'node_modules/.package-lock.json': `${JSON.stringify({ ...record, packages: left }, null, 2)}\n`,
    }),
  );

  // Declared: npm's code is 0 and its line goes on; here the gap ends it once npm has installed.
  const rest = DECLARED[2]!;
  expect.soft(npm[rest.name]!.output, label(rest)).toContain('after\n');
  expect
    .soft(rifty[rest.name]!.end, label(rest))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(rifty[rest.name]!.end.stdout, label(rest)).not.toContain('after');
  expect.soft(digest(rifty[rest.name]!.files), label(rest)).toEqual(digest(npm[rest.name]!.files));

  const two = DECLARED[3]!;
  const { 'ran-gap-other-install': mark, ...unmarked } = npm[two.name]!.files;
  expect.soft([npm[two.name]!.code, mark], label(two)).toEqual([0, '']);
  expect
    .soft(rifty[two.name]!.end, label(two))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(digest(rifty[two.name]!.files), label(two)).toEqual(digest(unmarked));
  expect.soft(locksOf(rifty[two.name]!.files), label(two)).toEqual(locksOf(unmarked));

  // As on main: a required package's gap and a gap in the line fail the command; npm's tree.
  for (const row of FAILING.slice(0, 2)) {
    expect.soft(npm[row.name]!.code, label(row)).toBe(1);
    expect
      .soft(rifty[row.name]!.end, label(row))
      .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
    expect.soft(digest(rifty[row.name]!.files), label(row)).toEqual(digest(npm[row.name]!.files));
  }
  // `npm rebuild` is refused by name, as on main (npm runs the scripts).
  const rebuild = FAILING[2]!;
  expect
    .soft(rifty[rebuild.name]!.end, label(rebuild))
    .toMatchObject({ status: 'exited', exitCode: 1 });
  expect.soft(rifty[rebuild.name]!.end.stderr, label(rebuild)).toContain('npm.rebuild');
});
