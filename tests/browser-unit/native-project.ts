/** One project in the Workbench and under native Node: what each command of it reports. */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, expect } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

export type Files = Readonly<Record<string, string>>;

export interface Run {
  readonly line: string;
  readonly exit: number;
  readonly out: string;
  readonly err: readonly string[];
}

/** To files: a terminal gets progress lines, which are timing. */
export const toFiles = (line: string) => `${line} > out.txt 2> err.txt`;

/** The files of `fixtures/<name>`, the manifest and the lock of `registry-locks/<scenario>`. */
export async function projectFiles(
  name: string,
  scenario = `bu-${name}`,
): Promise<Record<string, string>> {
  const fixtures = join(process.cwd(), 'tests/browser-unit/fixtures', name);
  const manifest = join(process.cwd(), 'tests/registry-locks', scenario, 'package.json');
  const files: Record<string, string> = {
    'package.json': await readFile(manifest, 'utf8'),
    ...registryLockFile('package-lock.json', scenario),
  };
  for (const file of await readdir(fixtures))
    files[file] = await readFile(join(fixtures, file), 'utf8');
  return files;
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

const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*m`, 'g');

/** Without colours, times and the project's directory; by test file, as they finish in any order. */
export function report(line: string, exit: number, out: string, err: string, root: string): Run {
  const plain = (text: string) =>
    text
      .replace(COLOURS, '')
      .replaceAll(root, '<root>')
      .replace(/ \(\d+(?:\.\d+)? m?s\)| \d+(?:\.\d+)?m?s$/gm, '')
      .replace(/^(?:Time: | *Start at | *Duration ).*$/gm, '');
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

export async function runsInNode(
  files: Files,
  lines: readonly string[],
  baseURL: string | undefined,
  after?: (cwd: string) => Promise<unknown>,
): Promise<Run[]> {
  const runs: Run[] = [];
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-native-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, file)), { recursive: true });
      await writeFile(join(cwd, file), text);
    }
    const flags = `--no-audit --no-fund --registry ${baseURL}/npm-registry/ --cache .npm-cache`;
    expect(await native(`npm install ${flags}`, cwd)).toBe(0);
    for (const line of lines) {
      const exit = await native(toFiles(line), cwd);
      const read = (name: string) => readFile(join(cwd, name), 'utf8');
      runs.push(report(line, exit, await read('out.txt'), await read('err.txt'), cwd));
    }
    await after?.(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  return runs;
}

export async function runsInWorkbench(
  page: Page,
  name: string,
  files: Files,
  lines: readonly string[],
  after?: () => Promise<unknown>,
): Promise<Run[]> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: `bu-${name}`,
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: name,
      templateId: `browser-unit:${name}`,
      files: Object.fromEntries(Object.entries(files).map(([file, text]) => [`/${file}`, text])),
      firstMaterialization: { kind: 'install' },
      entryPath: '/package.json',
    },
  });
  try {
    const install = await execLine(page, 'npm install --no-audit --no-fund');
    expect(install.exit, install.out).toBe(0);
    const root = (await execLine(page, 'pwd')).out.trim();
    const runs: Run[] = [];
    for (const line of lines) {
      const { exit } = await execLine(page, toFiles(line));
      const read = async (file: string) => (await execLine(page, `cat ${file}`)).out;
      runs.push(report(line, exit, await read('out.txt'), await read('err.txt'), root));
    }
    await after?.();
    return runs;
  } finally {
    await closeOwner(page);
  }
}
