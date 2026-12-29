/**
 * An Express project whose `npm test` is `node --test` with one failing test: what the runner prints
 * and how it ends, on native Node and on each browser host. CI scripts read these first.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { registryLockFile } from '../registry-locks/locks.ts';
import { terminalLine } from './terminal-oracle.ts';

const PROJECT = join(process.cwd(), 'tests/fixtures/node-test-project');

export interface TestRun {
  readonly exit: number | null;
  readonly out: string;
  readonly err: string;
}

export async function nodeTestProject(): Promise<Record<string, string>> {
  const files: Record<string, string> = {
    'package.json': `${JSON.stringify(
      {
        name: 'notes',
        version: '1.0.0',
        private: true,
        scripts: { test: 'node --test' },
        dependencies: { express: '4.21.2' },
      },
      null,
      2,
    )}\n`,
    ...registryLockFile('package-lock.json', 'bu-express'),
  };
  for (const path of await readdir(PROJECT, { recursive: true }))
    if (/\.m?js$/.test(path)) files[path] = await readFile(join(PROJECT, path), 'utf8');
  return files;
}

/** A frame of the runner's own, Node's or rifty's: `spec` writes it with `at`, coloured or not, `tap` without. */
const RUNNER_FRAME =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's colours
  /\n *(?:\x1b\[90m)? *(?:at )?[^\n(]*\((?:node:|https?:|blob:)[^\n]*?\)(?:\x1b\[39m)?(?= \{|\n)/g;
/** Absent where a page's clock did not tick within the test (0.1 ms without isolation): Node's `spec` prints no zero. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's colours
const TIME = / (?:\x1b\[90m)?\(\d+(?:\.\d+)?ms\)(?:\x1b\[39m)?/g;
/** npm's, on a terminal: rifty draws none (backlog npm-client/npm-progress-spinner). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: a terminal's codes
const SPINNER = /[\u2800-\u28ff]\x1b\[1G\x1b\[0K/g;

/** Without times, the project's directory, the runner's frames below a test's and npm's spinner. */
export const plainRun = ({ exit, out, err }: TestRun, root: string): TestRun => {
  const plain = (text: string) =>
    text
      .replaceAll(root, '<root>')
      .replace(RUNNER_FRAME, '')
      .replace(SPINNER, '')
      .replace(TIME, '')
      .replace(/(duration_ms:?) \d+(?:\.\d+)?/g, '$1 <ms>');
  return { exit, out: plain(out), err: plain(err) };
};

/** `lines` in the installed project on native Node, stdout and stderr in files. */
export async function nativeRuns(
  files: Readonly<Record<string, string>>,
  registry: string,
  lines: readonly string[],
): Promise<{ readonly runs: TestRun[]; readonly terminal: TestRun }> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-node-test-'));
  // Nothing of the caller's: npm and the runner colour and report otherwise in CI.
  const { PATH = '' } = process.env;
  const env = { PATH, HOME: cwd, TMPDIR: tmpdir(), npm_config_update_notifier: 'false' };
  const sh = (line: string): Promise<TestRun> =>
    new Promise((resolve) => {
      execFile('sh', ['-c', line], { cwd, env, timeout: 120_000 }, (error, out, err) =>
        resolve({ exit: error ? Number(error.code) : 0, out, err }),
      );
    });
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await writeFile(join(cwd, path), text);
    }
    const install = await sh(`npm install --no-audit --no-fund --registry ${registry}`);
    if (install.exit !== 0) throw new Error(install.err);
    const runs: TestRun[] = [];
    for (const line of lines) runs.push(plainRun(await sh(line), cwd));
    const { status, stdout, stderr } = await terminalLine('npm test', { cwd, env });
    return { runs, terminal: plainRun({ exit: status, out: stdout, err: stderr }, cwd) };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
