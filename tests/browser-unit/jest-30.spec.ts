/**
 * jest 30 and ts-jest in the Workbench report what native Node's report on the same files: passed and
 * failed tests, the place and the difference of each, a type error, a syntax error, the coverage.
 *
 * jest 30 resolves through `unrs-resolver`, which installs its WASI build at jest's first start. A lock
 * lane has no live registry, so the lock has it; native jest takes the binding of its own platform.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

const FIXTURES = join(process.cwd(), 'tests/browser-unit/fixtures/jest-30');
const MANIFEST = join(process.cwd(), 'tests/registry-locks/bu-jest-30/package.json');
/** `node:assert`'s own failures: jest quotes the program's line, no frame of rifty's. */
const ASSERTS = join(process.cwd(), 'tests/fixtures/assert-report/equal.test.js');
/** To files: a terminal gets progress lines, which are timing. */
const LINES = [
  'npx jest > out.txt 2> err.txt',
  'npx jest --runInBand --coverage > out.txt 2> err.txt',
  'npm test -- -t typed > out.txt 2> err.txt',
];

interface Run {
  readonly line: string;
  readonly exit: number;
  readonly out: string;
  readonly err: readonly string[];
}

function native(line: string, cwd: string): Promise<number> {
  // Nothing of the caller's: jest reports otherwise in CI and to an agent, npm reads its config there.
  const { PATH, TMPDIR } = process.env;
  const env = { PATH, TMPDIR, HOME: cwd, npm_config_update_notifier: 'false' };
  return new Promise((resolve) => {
    execFile('sh', ['-c', line], { cwd, env, timeout: 180_000 }, (error) =>
      resolve(error ? Number(error.code) : 0),
    );
  });
}

/** Without times and the project's directory; by test file, as they finish in any order. */
function report(line: string, exit: number, out: string, err: string, root: string): Run {
  const plain = (text: string) =>
    text
      .replaceAll(root, '<root>')
      .replace(/ \(\d+(?:\.\d+)? m?s\)/g, '')
      .replace(/^Time: .*$/m, '');
  return {
    line,
    exit,
    out: plain(out),
    err: plain(err)
      .split(/^(?=(?:PASS|FAIL|Snapshot Summary|Test Suites:))/m)
      .map((part) => part.trim())
      .sort(),
  };
}

test('jest 30 and ts-jest report as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    'package.json': await readFile(MANIFEST, 'utf8'),
    ...registryLockFile('package-lock.json', 'bu-jest-30'),
    // Not a fixture: the linter reads those.
    'syntax.test.cjs': "test('is not run', () => {\n  const = 1;\n});\n",
    'syntax-call.test.cjs': "test('is not run', () => {\n  expect(1).toBe(1\n});\n",
    'syntax-const.test.cjs': 'const answer\nexpect(answer).toBe(1);\n',
  };
  for (const file of await readdir(FIXTURES))
    files[file] = await readFile(join(FIXTURES, file), 'utf8');

  files['equal.test.js'] = await readFile(ASSERTS, 'utf8');

  const expected: Run[] = [];
  // Not `jest-…`: jest takes the packages of such a directory for its own and hides their frames.
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-native-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const flags = `--no-audit --no-fund --registry ${baseURL}/npm-registry/ --cache .npm-cache`;
    expect(await native(`npm install ${flags}`, cwd)).toBe(0);
    for (const line of LINES) {
      const exit = await native(line, cwd);
      const read = (name: string) => readFile(join(cwd, name), 'utf8');
      expected.push(report(line, exit, await read('out.txt'), await read('err.txt'), cwd));
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  expect(expected[0]?.err.at(-1)).toContain('Tests:       15 failed, 8 passed, 23 total');

  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-jest-30',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'jest-30',
      templateId: 'browser-unit:jest-30',
      files: Object.fromEntries(Object.entries(files).map(([file, text]) => [`/${file}`, text])),
      firstMaterialization: { kind: 'install' },
      entryPath: '/jest.config.js',
    },
  });
  try {
    const install = await execLine(page, 'npm install --no-audit --no-fund');
    expect(install.exit, install.out).toBe(0);
    const root = (await execLine(page, 'pwd')).out.trim();
    const observed: Run[] = [];
    for (const line of LINES) {
      const { exit } = await execLine(page, line);
      const read = async (name: string) => (await execLine(page, `cat ${name}`)).out;
      observed.push(report(line, exit, await read('out.txt'), await read('err.txt'), root));
    }
    expect(observed).toEqual(expected);
  } finally {
    await closeOwner(page);
  }
});
