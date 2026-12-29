/**
 * jest 30 and ts-jest in the Workbench report what native Node's report on the same files: passed and
 * failed tests, the place and the difference of each, a type error, a syntax error, the coverage.
 *
 * jest 30 resolves through `unrs-resolver`, which installs its WASI build at jest's first start. A lock
 * lane has no live registry, so the lock has it; native jest takes the binding of its own platform.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { sealedWorkbenchFixtureUrl } from './fixtures.ts';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

/** `node:assert`'s own failures: jest quotes the program's line, no frame of rifty's. */
const ASSERTS = join(process.cwd(), 'tests/fixtures/assert-report/equal.test.js');
/** One test file that lets everything go and one that stays reachable: `--detectLeaks` tells them apart by `gc()`. */
const LEAKS = join(process.cwd(), 'tests/fixtures/expose-gc');
const LINES = [
  'npx jest',
  'npx jest --runInBand --coverage',
  'npm test -- -t typed',
  'npx jest --detectLeaks lets-go holds-on',
  'node --expose-gc line.cjs',
  'node line.cjs',
];

async function leakFiles(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const file of await readdir(LEAKS)) files[file] = await readFile(join(LEAKS, file), 'utf8');
  return files;
}

test('jest 30 and ts-jest report as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = {
    ...(await projectFiles('jest-30')),
    // Not fixtures: the linter reads those.
    'syntax.test.cjs': "test('is not run', () => {\n  const = 1;\n});\n",
    'syntax-call.test.cjs': "test('is not run', () => {\n  expect(1).toBe(1\n});\n",
    'syntax-const.test.cjs': 'const answer\nexpect(answer).toBe(1);\n',
    'equal.test.js': await readFile(ASSERTS, 'utf8'),
    ...(await leakFiles()),
  };
  const expected = await runsInNode(files, LINES, baseURL);
  expect(expected[0]?.err.at(-1)).toContain('Tests:       15 failed, 11 passed, 26 total');
  expect(expected[3]?.err.join('\n')).toMatch(
    /FAIL .*holds-on.*suite is leaking memory.*PASS .*lets-go/s,
  );
  expect(expected[4]?.out).toBe('function undefined undefined true\n');
  expect(await runsInWorkbench(page, 'jest-30', files, LINES)).toEqual(expected);
});

type Workbench = typeof import('./fixtures/sealed-playground-workbench.ts');

/** One pair of a module and its test: which of them ran is all a list of files decides. */
const pair = (name: string) => ({
  [`${name}.js`]: 'module.exports = 1;\n',
  [`${name}.test.js`]: `test('${name}', () => expect(typeof require('./${name}')).toBe('number'));\n`,
});
const REPOSITORY = [
  'rm -rf .git',
  'git init -q -b main',
  'git config user.name Test',
  'git config user.email t@example.com',
  'git add .gitignore package.json *.js',
  'git commit -qm base',
  'git checkout -b feature',
  'echo "module.exports = 2;" > committed.js',
  'git commit -qam committed',
  'echo "module.exports = 2;" > edited.js',
  'cp quiet.test.js added.test.js',
].join(' && ');
const LISTS = [
  { line: 'npx jest -o --runInBand', ran: ['added', 'edited'] },
  { line: 'npx jest --changedSince=main --runInBand', ran: ['added', 'committed', 'edited'] },
  { line: 'npx jest --lastCommit --runInBand', ran: ['committed'] },
  { line: 'npx jest --changedSince=nope', ran: [] },
];
const passed = (text: string) => [
  ...new Set(
    [...stripVTControlCharacters(text).matchAll(/PASS +\.\/(\S+)\.test\.js/g)].map(
      ([, name]) => name,
    ),
  ),
];

/** `jest --watch` in a terminal: its first list, a write to quiet.js, the second list, `q`. */
const WATCH = 'npx jest --watch';
const WRITTEN = 'module.exports = 3;\n';
const watched = ({ exit, text }: { exit: unknown; text: string }) => ({
  exit,
  ran: text
    .split('Ran all test suites')
    .slice(0, 2)
    .map((run) => passed(run).sort()),
});

function watchInNode(cwd: string): Promise<{ exit: unknown; text: string }> {
  const { PATH, TMPDIR } = process.env;
  const jest = spawn('script', ['-qefc', WATCH, '/dev/null'], {
    cwd,
    env: { PATH, TMPDIR, HOME: cwd },
    timeout: 60_000,
  });
  let text = '';
  let lists = 0;
  jest.stdout.setEncoding('utf8').on('data', (chunk) => {
    text += chunk;
    const shown = text.split('Watch Usage').length - 1;
    if (shown === lists) return;
    lists = shown;
    if (lists === 1) writeFileSync(join(cwd, 'quiet.js'), WRITTEN);
    else jest.stdin.write('q');
  });
  return new Promise((resolve) => jest.on('close', (exit) => resolve({ exit, text })));
}

const watchInWorkbench = (page: Page): Promise<{ exit: unknown; text: string }> =>
  page.evaluate(
    async ({ url, line, written }) => {
      const { currentProject } = (await import(url)) as Workbench;
      const { files, terminals } = currentProject();
      const terminal = terminals.open();
      let text = '';
      let lists = 0;
      const detach = terminal.attach((chunk) => {
        text += chunk;
        const shown = text.split('Watch Usage').length - 1;
        if (shown === lists) return;
        lists = shown;
        if (lists === 1)
          void files.readFile('/quiet.js').then(({ version }) =>
            files.writeFile('/quiet.js', new TextEncoder().encode(written), {
              expectedVersion: version,
            }),
          );
        else void terminal.write('q');
      });
      const run = terminal.run(line, { stdinIsTTY: true });
      const late = setTimeout(() => void run.stop(), 60_000);
      const { code } = await run.exited;
      clearTimeout(late);
      detach();
      return { exit: code, text };
    },
    { url: sealedWorkbenchFixtureUrl, line: WATCH, written: WRITTEN },
  );

test('jest runs the tests of changed files: -o, --changedSince, --lastCommit, --watch', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const project = await projectFiles('jest-30');
  const files = {
    'package.json': project['package.json']!,
    ...registryLockFile('package-lock.json', 'bu-jest-30'),
    '.gitignore': 'node_modules/\n.npm-cache/\nout.txt\nerr.txt\n',
    ...pair('committed'),
    ...pair('edited'),
    ...pair('quiet'),
  };
  const lines = [REPOSITORY, ...LISTS.map(({ line }) => line)];
  let native: Awaited<ReturnType<typeof watchInNode>> | undefined;
  const expected = await runsInNode(files, lines, baseURL, async (cwd) => {
    native = await watchInNode(cwd);
  });
  expect(expected[0]?.exit, JSON.stringify(expected[0])).toBe(0);
  const lists = expected.slice(1);
  expect(lists.map(({ err }) => passed(err.join('\n')).sort())).toEqual(LISTS.map((l) => l.ran));
  expect(lists.map(({ exit }) => exit)).toEqual([0, 0, 0, 1]);
  expect(lists[3]?.err.join('\n')).toContain("fatal: bad revision 'nope...HEAD'");
  const twice = { exit: 0, ran: [LISTS[0]?.ran, ['added', 'edited', 'quiet']] };
  expect(watched(native!), native?.text).toEqual(twice);

  let guest: Awaited<ReturnType<typeof watchInWorkbench>> | undefined;
  const runs = await runsInWorkbench(page, 'jest-30', files, lines, async () => {
    guest = await watchInWorkbench(page);
  });
  // `git checkout -b` says where it is; nothing of the first line is jest's.
  expect(runs.slice(1)).toEqual(lists);
  expect(watched(guest!), guest?.text).toEqual(twice);
});
