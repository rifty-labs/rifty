import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const SCENARIO = 'bu-esbuild-direct';
const LOCK = path(`../registry-locks/${SCENARIO}`);
const FILES: Readonly<Record<string, string>> = {
  'package.json': readFileSync(join(LOCK, 'package.json'), 'utf8'),
  'build.mjs': readFileSync(path('../fixtures/fs-glob/build.mjs'), 'utf8'),
  'src/index.ts':
    "import { name } from './internal/name';\nexport default `index ${name}` as string;\n",
  'src/pages/home.tsx': "export default 'home' satisfies string;\n",
  'src/pages/home.test.ts': 'throw new Error("a test is no entry point");\n',
  'src/internal/name.ts': "export const name: string = 'inner';\n",
};
/** What an agent types to look around a project. */
const LIST = `node -p "fs.globSync('{src,*.mjs}/**', { exclude: ['src/pages'] }).sort().join()"`;

function inNode(registry: string): { list: string; build: string } {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-fs-glob-'));
  const run = (command: string, args: string[], shell = false) => {
    const { status, stdout, stderr } = spawnSync(command, args, {
      cwd: dir,
      encoding: 'utf8',
      shell,
      env: { ...process.env, FORCE_COLOR: '0' }, // Playwright's workers set it
      timeout: 120_000,
    });
    expect(status, stderr).toBe(0);
    return stdout;
  };
  try {
    for (const [name, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    const list = run(LIST, [], true);
    const locked = registryLock(SCENARIO) !== undefined;
    if (locked) cpSync(join(LOCK, 'package-lock.json'), join(dir, 'package-lock.json'));
    const install = [locked ? 'ci' : 'install', '--no-audit', '--no-fund'];
    run('npm', locked ? [...install, '--registry', registry] : install);
    return { list, build: run(process.execPath, ['build.mjs']) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a build script bundles the files fs.glob finds, from the terminal as Node; the first glob reads node-glob.js', async ({
  page,
  baseURL,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  const expected = inNode(`${baseURL}/npm-registry/`);
  expect(expected.build).toContain('home');
  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/node-glob.js')) requests.push(request.url());
  });
  await bootShell(page);
  await openShellTerminal(page);
  const run = async (line: string, timeout: number) => {
    await runTerminalLineSettled(page, line, timeout);
    expect([line, await terminalHistoryExitCode(page, line)]).toEqual([line, 0]);
    const buffer = await terminalBuffer(page);
    // The terminal wraps a line at its width.
    return buffer.slice(buffer.lastIndexOf('> node') + 2).replaceAll(/\s+/gu, '');
  };
  await run('mkdir work && cd work', 10_000);
  const seedFile = testInfo.outputPath('files.json');
  writeFileSync(seedFile, JSON.stringify(FILES));
  await run(
    `node -e "fetch('${new URL(page.url()).origin}/@fs${seedFile}').then((r)=>r.json()).then((files)=>{const fs=require('fs'),path=require('path');for(const f in files){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,files[f])}})"`,
    60_000,
  );
  expect(requests).toEqual([]);
  expect(await run(LIST, 60_000)).toContain(expected.list.replaceAll(/\s+/gu, ''));
  expect(requests.length).toBe(1);

  await seedRegistryScenario(page, SCENARIO, { 'package-lock.json': 'work/package-lock.json' });
  await run('npm install', 180_000);
  await expectTerminalContains(page, 'npm: + esbuild@', 10_000);
  expect(await run('node build.mjs', 120_000)).toContain(expected.build.replaceAll(/\s+/gu, ''));
});
