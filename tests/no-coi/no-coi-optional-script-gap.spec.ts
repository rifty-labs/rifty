import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  ASKED,
  BUNDLED,
  DECLARED,
  ENDED,
  FAILING,
  type Files,
  IMAGE,
  KNOWN,
  REFUSED,
  ROWS,
  type Row,
  STARTED,
  besideNpm,
  digest,
} from './fixtures/optional-script-gap.ts';
/**
 * No COI, a package's install script reaches a declared gap. npm 11.21.3 beside: an optional package
 * goes and the install completes; the command then ends with the structured gap, as any gap does
 * (compat process.md). What the project holds after it is npm's: every file by its text, a command of
 * `.bin` by what it leads to, another link by being there; empty directories are not seen.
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
  const { npm, rifty } = await besideNpm(page, [...ROWS, ...REFUSED, ...DECLARED, ...FAILING]);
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
  for (const after of REFUSED) {
    expect.soft(npm[after.name]!.code, label(after)).toBe(0);
    expect.soft(npm[after.name]!.files[after.done], label(after)).toBeDefined();
    expect
      .soft(rifty[after.name]!.end, label(after))
      .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
    expect.soft(rifty[after.name]!.end.stderr, label(after)).toContain('no-coi.nodeAfterLiveExit');
    const kept = Object.keys(rifty[after.name]!.files).filter(
      (path) => !path.startsWith('nested/'),
    );
    expect
      .soft(kept.sort(), label(after))
      .toEqual(['gap.js', 'package.json', 'ran-gap-install-install']);
  }

  // Declared: rifty drops what the gap stopped; Node would have run it, npm keeps it.
  const passes = DECLARED[0]!;
  const kept = npm[passes.name]!.files;
  const record = JSON.parse(kept['node_modules/.package-lock.json']!);
  const { 'node_modules/gap-node-passes': dropped, ...left } = record.packages;
  expect.soft(npm[passes.name]!.code, label(passes)).toBe(0);
  expect.soft(dropped, label(passes)).toBeDefined();
  expect
    .soft(rifty[passes.name]!.end, label(passes))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(rifty[passes.name]!.end.stderr, label(passes)).toBe('');
  expect.soft(digest(rifty[passes.name]!.files), label(passes)).toEqual(
    digest({
      ...Object.fromEntries(
        Object.entries(kept).filter(([path]) => !path.startsWith('node_modules/gap-node-passes/')),
      ),
      'node_modules/.package-lock.json': `${JSON.stringify({ ...record, packages: left }, null, 2)}\n`,
    }),
  );

  // Declared: npm's code is 0 and its line goes on; here the gap ends it once npm has installed.
  const rest = DECLARED[1]!;
  expect.soft(npm[rest.name]!.output, label(rest)).toContain('after\n');
  expect
    .soft(rifty[rest.name]!.end, label(rest))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(rifty[rest.name]!.end.stdout, label(rest)).not.toContain('after');
  expect.soft(digest(rifty[rest.name]!.files), label(rest)).toEqual(digest(npm[rest.name]!.files));

  const two = DECLARED[2]!;
  const { 'ran-gap-other-install': mark, ...unmarked } = npm[two.name]!.files;
  expect.soft([npm[two.name]!.code, mark], label(two)).toEqual([0, '']);
  expect
    .soft(rifty[two.name]!.end, label(two))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(digest(rifty[two.name]!.files), label(two)).toEqual(digest(unmarked));
  expect.soft(locksOf(rifty[two.name]!.files), label(two)).toEqual(locksOf(unmarked));

  // Declared: the project's own `node` is refused by name, its script fails; what is installed stays.
  const own = DECLARED[3]!;
  expect
    .soft(rifty[own.name]!.end, label(own))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(rifty[own.name]!.end.stderr, label(own)).toContain('no-coi.nodeAfterLiveExit');
  const { 'ran-line': ownMark, ...installed } = npm[own.name]!.files;
  expect.soft(ownMark, label(own)).toBe('');
  expect.soft(digest(rifty[own.name]!.files), label(own)).toEqual(digest(installed));

  // Declared (compat process.md, shared realm): the script's `JSON.stringify` writes both locks.
  for (const [row, end] of [
    [DECLARED[4]!, { status: 'failed', exitCode: null, error: GAP }],
    [DECLARED[5]!, { status: 'exited', exitCode: 0 }],
  ] as const) {
    expect.soft(rifty[row.name]!.end, label(row)).toMatchObject(end);
    for (const path of LOCKS) {
      expect.soft(npm[row.name]!.files[path], label(row)).not.toContain('[redacted]');
      expect.soft(rifty[row.name]!.files[path], label(row)).toContain('[redacted]');
    }
  }

  // As on main: a required package's gap and a gap in the line fail the command; npm's tree.
  for (const row of FAILING.slice(0, 2)) {
    expect.soft(npm[row.name]!.code, label(row)).toBe(1);
    expect
      .soft(rifty[row.name]!.end, label(row))
      .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
    expect.soft(digest(rifty[row.name]!.files), label(row)).toEqual(digest(npm[row.name]!.files));
  }
  // npm's report of the required package has the gap's own.
  const { stderr } = rifty[FAILING[0]!.name]!.end;
  expect.soft(stderr, label(FAILING[0]!)).toContain('npm error command failed');
  expect
    .soft(stderr, label(FAILING[0]!))
    .toContain('npm error NotImplementedError: Not implemented: worker_threads.Worker');
  // `npm rebuild` is refused by name, as on main (npm runs the scripts).
  const rebuild = FAILING[2]!;
  expect
    .soft(rifty[rebuild.name]!.end, label(rebuild))
    .toMatchObject({ status: 'exited', exitCode: 1 });
  expect.soft(rifty[rebuild.name]!.end.stderr, label(rebuild)).toContain('npm.rebuild');
  // What the shell itself refuses fails the install by name, optional or not (npm: 0): as on main
  // where no gap came before it.
  const [optional, required, late, lockless] = FAILING.slice(3) as [Row, Row, Row, Row];
  expect
    .soft(rifty[optional.name]!.end, label(optional))
    .toMatchObject({ status: 'exited', exitCode: 1 });
  for (const row of [optional, required, late]) {
    expect.soft(npm[row.name]!.code, label(row)).toBe(0);
    expect.soft(rifty[row.name]!.end.stderr, label(row)).toContain('shell.background');
    expect.soft(rifty[row.name]!.files['node_modules/plain/package.json']).toBeUndefined();
  }
  expect
    .soft(rifty[required.name]!.end, label(required))
    .toMatchObject({ status: 'exited', exitCode: 0 });
  expect.soft(rifty[required.name]!.files.recovered, label(required)).toBe('recovered\n');
  expect
    .soft(rifty[late.name]!.end, label(late))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect
    .soft(rifty[lockless.name]!.end, label(lockless))
    .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  expect.soft(rifty[lockless.name]!.files.after, label(lockless)).toBeUndefined();
  expect.soft(rifty[lockless.name]!.end.stderr, label(lockless)).toContain('EISDIR');
  expect
    .soft(rifty[lockless.name]!.files['node_modules/plain/package.json'], label(lockless))
    .toBeDefined();
});

test('no-COI: after a gap rifty’s npm runs in a script, what the npm of the image answers is refused', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { npm, rifty } = await besideNpm(page, Object.values(IMAGE), {
    serviceWorker: true,
    image: buildNpmImage(),
  });
  const label = (row: Row) =>
    `${row.name}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
  for (const row of [IMAGE.ours, IMAGE.theirs]) {
    expect.soft(npm[row.name]!.code, label(row)).toBe(0);
    expect
      .soft(rifty[row.name]!.end, label(row))
      .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  }
  const { ours, theirs, trace } = IMAGE;
  expect.soft(rifty[trace.name]!.end.stdout, label(trace)).toContain('UNMET OPTIONAL DEPENDENCY');
  expect.soft(digest(rifty[ours.name]!.files), label(ours)).toEqual(digest(npm[ours.name]!.files));
  expect.soft(rifty[theirs.name]!.end.stderr, label(theirs)).toContain('no-coi.nodeAfterLiveExit');
  const { own, ...installed } = npm[theirs.name]!.files;
  expect.soft(own, label(theirs)).toBe('own\n');
  expect.soft(digest(rifty[theirs.name]!.files), label(theirs)).toEqual(digest(installed));
});

test('no-COI: in an install a program starts a gap is that script’s failure alone', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { npm, rifty } = await besideNpm(page, Object.values(STARTED), { serviceWorker: true });
  const label = (row: Row) =>
    `${row.name}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
  const quiet = { status: 'exited', exitCode: 0, stderr: '' };
  for (const [row, code] of [
    [STARTED.passes, 0],
    [STARTED.later, 0],
    [STARTED.byRun, 0],
    [STARTED.required, 1],
  ] as const) {
    expect.soft(npm[row.name]!.output, label(row)).toContain(`npm ended ${code}\n`);
    expect.soft(rifty[row.name]!.end.stdout, label(row)).toContain(`npm ended ${code}\n`);
    expect.soft(rifty[row.name]!.end, label(row)).toMatchObject({ status: 'exited', exitCode: 0 });
    expect.soft(rifty[row.name]!.end.error, label(row)).toBeUndefined();
  }
  expect
    .soft(rifty[STARTED.required.name]!.end.stderr, label(STARTED.required))
    .toContain('npm error NotImplementedError: Not implemented: worker_threads.Worker');
  expect.soft(rifty[STARTED.byRun.name]!.files.on, label(STARTED.byRun)).toBe('on\n');
  for (const row of [STARTED.later, STARTED.byRun, STARTED.required])
    expect.soft(digest(rifty[row.name]!.files), label(row)).toEqual(digest(npm[row.name]!.files));
  // The shell runs this install; the gap is two programs down.
  const { inChild } = STARTED;
  const child = 'node_modules/gap-in-child/package.json';
  expect.soft(npm[inChild.name]!.files[child], label(inChild)).toBeDefined();
  expect.soft(rifty[inChild.name]!.files[child], label(inChild)).toBeUndefined();
  expect.soft(rifty[inChild.name]!.end, label(inChild)).toMatchObject(quiet);
  expect.soft(rifty[inChild.name]!.end.error, label(inChild)).toBeUndefined();
  expect.soft(rifty[inChild.name]!.files.on, label(inChild)).toBe('on\n');
  // Without a word: npm keeps the package.
  const { passes } = STARTED;
  const gone = 'node_modules/gap-node-passes/package.json';
  expect.soft(npm[passes.name]!.files[gone], label(passes)).toBeDefined();
  expect.soft(rifty[passes.name]!.files[gone], label(passes)).toBeUndefined();
  expect
    .soft(rifty[passes.name]!.files['node_modules/plain/package.json'], label(passes))
    .toBeDefined();
  expect.soft(rifty[passes.name]!.end.stderr, label(passes)).toBe('');
});

// KNOWN DIFFERENCE, not how it should be: after a red first install the repeated one is silent and the
// package is not there (docs/backlog/npm-client/bundled-optional-gap-next-install-silent.md).
// Red at `again` or `blank`: if the package is there, or the command says it is not, the difference is gone:
// expect that here, drop the ⚠️ sentence of compat package-tooling.md and the backlog item.
// Red at `exits`: rifty left npm where the script really fails; that is a defect.
test('no-COI: KNOWN DIFFERENCE: the install after a bundled optional package’s gap is silent', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { first, again, blank, ci, exits } = BUNDLED;
  const { npm, rifty } = await besideNpm(page, [first, again, blank, ci, ...exits]);
  const label = (row: Row) =>
    `${row.name}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
  const dir = 'node_modules/bundler-passes/node_modules/gap-bundled';
  for (const row of [first, again, blank, ci]) {
    expect.soft(npm[row.name]!.code, label(row)).toBe(0);
    expect.soft(npm[row.name]!.files[`${dir}/package.json`], label(row)).toBeDefined();
    expect.soft(rifty[row.name]!.files[`${dir}/package.json`], label(row)).toBeUndefined();
  }
  for (const row of [first, ci])
    expect
      .soft(rifty[row.name]!.end, label(row))
      .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
  for (const row of [again, blank]) {
    const { end, files } = rifty[row.name]!;
    expect.soft(end, label(row)).toMatchObject({ status: 'exited', exitCode: 0, stderr: '' });
    expect.soft(end.stdout, label(row)).not.toContain('gap-bundled');
    expect.soft(files['node_modules/.package-lock.json'], label(row)).toContain(`"${dir}"`);
  }
  // The same pairs where the script fails on Node too: as npm, and main alike.
  for (const row of exits) {
    expect.soft(npm[row.name]!.code, label(row)).toBe(0);
    expect.soft(rifty[row.name]!.end, label(row)).toMatchObject({ status: 'exited', exitCode: 0 });
    expect.soft(digest(rifty[row.name]!.files), label(row)).toEqual(digest(npm[row.name]!.files));
  }
});

// Declared (compat process.md, shared realm). Red: rifty no longer asks what a program may replace.
// Then expect `GAP` and no `after` in all five, and drop the compat words and
// docs/backlog/shell/line-end-known-by-replaceable-built-ins.md.
test('no-COI: a program that replaces what rifty asks hides the line’s end or the gap', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { npm, rifty } = await besideNpm(page, Object.values(ASKED));
  const label = (row: Row) =>
    `${row.name}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
  for (const row of [ASKED.instance, ASKED.instanceBefore, ASKED.instanceInLine]) {
    expect
      .soft(rifty[row.name]!.end, label(row))
      .toMatchObject({ status: 'failed', exitCode: null, error: GAP });
    expect.soft(rifty[row.name]!.files.after, label(row)).toBe('after\n');
  }
  for (const row of [ASKED.error, ASKED.errorInLine]) {
    const { end, files } = rifty[row.name]!;
    expect
      .soft(end, label(row))
      .toMatchObject({ status: 'failed', exitCode: null, error: { name: 'Error' } });
    expect.soft(end.error!.feature, label(row)).toBeUndefined();
    expect.soft(files.after, label(row)).toBeUndefined();
  }
  for (const row of [ASKED.instance, ASKED.instanceBefore, ASKED.error]) {
    expect.soft(npm[row.name]!.code, label(row)).toBe(0);
    expect.soft(npm[row.name]!.files.after, label(row)).toBeUndefined();
  }
});

test('no-COI: after a gap the line ends whatever the installer throws', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { npm, rifty } = await besideNpm(page, ENDED);
  for (const row of ENDED) {
    const label = `${row.name}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
    const { end, files } = rifty[row.name]!;
    expect.soft(npm[row.name]!.code, label).toBe(0);
    expect.soft(end, label).toMatchObject({ status: 'failed', exitCode: null, error: GAP });
    expect.soft(end.stderr, label).toMatch(/^npm: ./);
    expect.soft(files.after, label).toBeUndefined();
    // The installer did get there: the tree is in place, its lock is what failed.
    expect.soft(files['node_modules/plain/package.json'], label).toBeDefined();
    expect.soft(files['package-lock.json'], label).toBeUndefined();
  }
});

test('no-COI: what else differs from npm after an optional package’s gap, and without one', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { npm, rifty } = await besideNpm(page, Object.values(KNOWN));
  const label = (row: Row) =>
    `${row.name}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
  const failed = { status: 'failed', exitCode: null, error: GAP };
  const passed = { status: 'exited', exitCode: 0 };
  for (const row of Object.values(KNOWN)) expect.soft(npm[row.name]!.code, label(row)).toBe(0);

  // npm takes the command away with the package that failed; here it stays the other package's.
  for (const [row, end] of [
    [KNOWN.commandGap, failed],
    [KNOWN.commandExit, passed],
  ] as const) {
    const { 'node_modules/.bin/plain': launcher, ...rest } = rifty[row.name]!.files;
    expect.soft(rifty[row.name]!.end, label(row)).toMatchObject(end);
    expect.soft(launcher, label(row)).toBe(`-> ${rest['node_modules/plain/bin/plain.js']}`);
    expect.soft(digest(rest), label(row)).toEqual(digest(npm[row.name]!.files));
  }

  // npm's record keeps the directory whose link left.
  const RECORD = 'node_modules/.package-lock.json';
  for (const [row, end] of [
    [KNOWN.localGap, failed],
    [KNOWN.localExit, passed],
  ] as const) {
    expect.soft(rifty[row.name]!.end, label(row)).toMatchObject(end);
    const { [RECORD]: theirs, ...npmRest } = npm[row.name]!.files;
    const { [RECORD]: ours, ...rest } = rifty[row.name]!.files;
    expect.soft(digest(rest), label(row)).toEqual(digest(npmRest));
    const { 'libs/local': kept, ...left } = JSON.parse(theirs!).packages;
    expect.soft(kept, label(row)).toBeDefined();
    expect.soft(JSON.parse(ours!).packages, label(row)).toEqual(left);
  }

  // npm deletes the directory's files, the user's own too; here they stay.
  const { directoryNeeds } = KNOWN;
  expect.soft(rifty[directoryNeeds.name]!.end, label(directoryNeeds)).toMatchObject(failed);
  const { 'libs/local/package.json': manifest, 'libs/local/mine.js': mine } =
    rifty[directoryNeeds.name]!.files;
  expect.soft([manifest, mine].includes(undefined as never), label(directoryNeeds)).toBe(false);
  expect
    .soft(npm[directoryNeeds.name]!.files['libs/local/mine.js'], label(directoryNeeds))
    .toBeUndefined();

  // The next command: the gap's script runs again; what the refusal dropped comes back with its end.
  const { nextAdds, nextSame, nextIgnored, nextCarrier, nextWayOut } = KNOWN;
  expect.soft(rifty[nextAdds.name]!.end, label(nextAdds)).toMatchObject(failed);
  expect
    .soft(rifty[nextAdds.name]!.files['node_modules/blank/package.json'], label(nextAdds))
    .toBeDefined();
  const thenOk = 'node_modules/then-ok/package.json';
  expect.soft(rifty[nextSame.name]!.end, label(nextSame)).toMatchObject({ ...failed, stderr: '' });
  const passing = 'node_modules/gap-node-passes/package.json';
  expect.soft(rifty[nextIgnored.name]!.end, label(nextIgnored)).toMatchObject(passed);
  expect.soft(rifty[nextIgnored.name]!.files[passing], label(nextIgnored)).toBeDefined();
  expect.soft(rifty[nextCarrier.name]!.end, label(nextCarrier)).toMatchObject(passed);
  expect.soft(rifty[nextCarrier.name]!.files[thenOk], label(nextCarrier)).toBeDefined();
  expect.soft(npm[nextSame.name]!.files[thenOk], label(nextSame)).toBeDefined();
  expect.soft(rifty[nextSame.name]!.files[thenOk], label(nextSame)).toBeUndefined();
  expect.soft(rifty[nextWayOut.name]!.end, label(nextWayOut)).toMatchObject(passed);
  expect
    .soft(digest(rifty[nextWayOut.name]!.files), label(nextWayOut))
    .toEqual(digest(npm[nextWayOut.name]!.files));

  // Stop in a package's script undoes the install either way; after a gap the command's end is the gap.
  for (const [row, end] of [
    [KNOWN.stopGap, failed],
    [KNOWN.stopExit, { status: 'cancelled', exitCode: 130 }],
  ] as const) {
    const { files, stopped } = rifty[row.name]!;
    expect.soft(npm[row.name]!.files['node_modules/plain/package.json'], label(row)).toBeDefined();
    expect.soft(rifty[row.name]!.end, label(row)).toMatchObject(end);
    expect.soft(stopped, label(row)).toBe(true);
    expect.soft(rifty[row.name]!.end.stderr, label(row)).toBe('');
    expect.soft(files.asleep, label(row)).toBe('asleep\n');
    expect.soft(files['node_modules/plain/package.json'], label(row)).toBeUndefined();
    expect.soft(files['package-lock.json'], label(row)).toBeUndefined();
  }

  // In the project's own script the install stays, either way.
  for (const [row, end] of [
    [KNOWN.stopOwnGap, failed],
    [KNOWN.stopOwnExit, { status: 'cancelled', exitCode: 130 }],
  ] as const) {
    expect.soft(rifty[row.name]!.end, label(row)).toMatchObject(end);
    expect.soft(rifty[row.name]!.stopped, label(row)).toBe(true);
    expect.soft(digest(rifty[row.name]!.files), label(row)).toEqual(digest(npm[row.name]!.files));
  }

  // What a program a gap ends wrote into a pipe is lost, of npm too; the rest is printed.
  const { piped } = KNOWN;
  expect.soft(npm[piped.name]!.output, label(piped)).toContain('npm error command failed');
  expect
    .soft(rifty[piped.name]!.end, label(piped))
    .toMatchObject({ ...failed, stdout: '', stderr: '' });
  const { pipedOut } = KNOWN;
  expect.soft(rifty[pipedOut.name]!.end, label(pipedOut)).toMatchObject({ ...failed, stdout: '' });
  expect.soft(rifty[pipedOut.name]!.end.stderr, label(pipedOut)).toContain(GAP.feature);

  // The npm that met the gap, or lost a package to the refusal, ends the script that ran it: a
  // required package's fails the install, an optional one leaves, the project's own stops there and
  // only the command's end tells why.
  for (const [row, lost, outer] of [
    [KNOWN.nestedGap, 'gap-install', 'undone'],
    [KNOWN.nestedRefused, 'scripted', 'undone'],
    [KNOWN.nestedOptional, 'gap-install', 'kept'],
    [KNOWN.nestedOptionalRefused, 'scripted', 'kept'],
    [KNOWN.ownGap, 'gap-install', 'kept'],
    [KNOWN.ownCut, 'scripted', 'kept'],
  ] as const) {
    const { end, files } = rifty[row.name]!;
    expect.soft(npm[row.name]!.files.on, label(row)).toBe('on\n');
    expect.soft(npm[row.name]!.files['node_modules/plain/package.json'], label(row)).toBeDefined();
    // npm's nested install ran the package's script.
    const ran = `nested/ran-${lost}-${lost === 'scripted' ? 'postinstall' : 'install'}`;
    expect.soft(npm[row.name]!.files[ran], label(row)).toBe('');
    expect
      .soft(npm[row.name]!.files['nested/package-lock.json'], label(row))
      .toContain(`node_modules/${lost}`);
    expect.soft(end, label(row)).toMatchObject(failed);
    // That npm went to its end: its lock names the package it dropped.
    expect.soft(files['nested/package-lock.json'], label(row)).toContain(`node_modules/${lost}`);
    expect.soft(files['nested/node_modules/.package-lock.json'], label(row)).toBeDefined();
    expect.soft(files[`nested/node_modules/${lost}/package.json`], label(row)).toBeUndefined();
    expect.soft(files.on, label(row)).toBeUndefined();
    for (const path of ['node_modules/plain/package.json', 'package-lock.json'])
      expect.soft(path in files, label(row)).toBe(outer === 'kept');
  }
  // The gap itself is not forgiven either.
  for (const row of [KNOWN.forgivenRequired, KNOWN.forgivenOptional]) {
    const { end, files } = rifty[row.name]!;
    expect.soft(npm[row.name]!.files['node_modules/gap-forgiven/package.json']).toBeDefined();
    expect.soft(end, label(row)).toMatchObject(failed);
    expect.soft(files['node_modules/gap-forgiven/package.json'], label(row)).toBeUndefined();
    for (const path of ['node_modules/plain/package.json', 'package-lock.json'])
      expect.soft(path in files, label(row)).toBe(row === KNOWN.forgivenOptional);
  }
  const forgives = KNOWN.ownForgives;
  // npm's nested install failed, and the line went on past it.
  expect.soft(npm[forgives.name]!.files['nested/ran-gap-install-install']).toBe('');
  expect.soft(npm[forgives.name]!.output, label(forgives)).toContain('npm error command failed');
  expect.soft(npm[forgives.name]!.files.on, label(forgives)).toBe('on\n');
  expect.soft(rifty[forgives.name]!.end, label(forgives)).toMatchObject(failed);
  expect.soft(rifty[forgives.name]!.end.stderr, label(forgives)).toContain(GAP.feature);
  expect.soft(rifty[forgives.name]!.files.on, label(forgives)).toBeUndefined();
  expect
    .soft(rifty[forgives.name]!.files['node_modules/plain/package.json'], label(forgives))
    .toBeDefined();
  for (const row of [KNOWN.nestedGap, KNOWN.nestedRefused])
    expect.soft(rifty[row.name]!.end.stderr, label(row)).toContain('npm error command failed');
  for (const [row, name] of [
    [KNOWN.nestedOptional, 'nest-gap'],
    [KNOWN.nestedOptionalRefused, 'nest-refused'],
  ] as const) {
    const gone = `node_modules/${name}/package.json`;
    expect.soft(npm[row.name]!.files[gone], label(row)).toBeDefined();
    expect.soft(rifty[row.name]!.files[gone], label(row)).toBeUndefined();
  }
  for (const row of [KNOWN.ownGap, KNOWN.ownCut])
    expect.soft(rifty[row.name]!.end.stderr, label(row)).toBe('');
});
