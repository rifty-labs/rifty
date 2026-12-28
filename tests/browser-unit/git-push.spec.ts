import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';
import { GIT_TEST, gitServer } from './git-server.ts';

// Readings: git 2.53.0 on Linux, 2026-12-24, against the same repository.
test.use(GIT_TEST);
test('git push from the terminal to a real git server', async ({ page }) => {
  test.setTimeout(120_000);
  const projects = mkdtempSync(join(tmpdir(), 'rifty-git-push-'));
  const up = join(projects, 'up.git');
  const host = (...args: string[]) =>
    execFileSync('git', ['-C', up, ...args], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', up]);
  host('config', 'http.receivepack', 'true');
  const server = gitServer(projects);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'git-push',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const run = async (line: string) => {
    const { exit, out } = await execLine(page, line);
    return { exit, out: out.replaceAll('\r\n', '\n').replace(/\b[0-9a-f]{7}\b/g, '…') };
  };
  const url = `https://git.test:${port}/up.git`;
  try {
    await writeOwnerFile(page, '/scratch/a', '1\n');
    await run(`git remote add origin ${url}`);
    await run('git add a');
    expect((await run('git commit -m one')).exit).toBe(0);
    await run('git tag v1');
    expect(await run('git push --porcelain -u origin main --tags')).toEqual({
      exit: 0,
      out: `To ${url}\n*\trefs/heads/main:refs/heads/main\t[new branch]\n*\trefs/tags/v1:refs/tags/v1\t[new tag]\nbranch 'main' set up to track 'origin/main'.\nDone\n`,
    });
    expect(host('log', '--format=%s %D', '-1', 'main')).toBe('one HEAD -> main, tag: v1');
    expect(host('show', 'main:a')).toBe('1');
    expect(await run('git push')).toEqual({ exit: 0, out: 'Everything up-to-date\n' });
    // Someone else's commit is not written over.
    const theirs = host(
      '-c',
      'user.name=O',
      '-c',
      'user.email=o@example.invalid',
      'commit-tree',
      '-p',
      'main',
      '-m',
      'theirs',
      'main^{tree}',
    );
    host('update-ref', 'refs/heads/main', theirs);
    await writeOwnerFile(page, '/scratch/a', '2\n');
    await run('git add a');
    expect((await run('git commit -m two')).exit).toBe(0);
    const refused = await run('git push');
    expect(refused.exit).toBe(1);
    expect(refused.out).toContain(' ! [rejected]        main -> main (fetch first)\nerror: failed');
    expect(host('rev-parse', 'main')).toBe(theirs);
  } finally {
    await closeOwner(page);
    server.close();
    rmSync(projects, { recursive: true, force: true });
  }
});

test('Husky pre-push runs npm test before any objects leave the Workbench', async ({ page }) => {
  test.setTimeout(180_000);
  const projects = mkdtempSync(join(tmpdir(), 'rifty-husky-push-'));
  const up = join(projects, 'up.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', up]);
  execFileSync('git', ['-C', up, 'config', 'http.receivepack', 'true']);
  const refs = () =>
    execFileSync('git', ['-C', up, 'for-each-ref', '--format=%(refname) %(objectname)'], {
      encoding: 'utf8',
    });
  const server = gitServer(projects);
  const requests: string[] = [];
  server.on('request', (req) => {
    if (req.method !== 'OPTIONS') requests.push(req.method!);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `https://git.test:${(server.address() as AddressInfo).port}/up.git`;
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'husky-push',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  const run = async (line: string) => {
    const { exit, out } = await execLine(page, line);
    return { exit, out: out.replaceAll('\r\n', '\n') };
  };
  try {
    const files = {
      ...registryLockFile('package-lock.json', 'bu-child-sync'),
      'package.json': JSON.stringify({
        name: 'bu-child-sync',
        private: true,
        scripts: { test: 'node test.cjs' },
        dependencies: { husky: '9.1.7', shelljs: '0.10.0' },
      }),
      '.npmrc': 'update-notifier=false\naudit=false\nprogress=false\n',
      'test.cjs': `const {execFileSync}=require('node:child_process');
execFileSync('git',['config','test.nested','yes']);
console.log('checked '+execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim());
if(require('node:fs').existsSync('reject'))process.exitCode=3;`,
    };
    for (const [path, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const setup = await run(
      `npm install --ignore-scripts && git remote add origin ${url} && git add package.json && git commit -qm first && node_modules/.bin/husky && touch reject`,
    );
    expect(setup.exit, setup.out).toBe(0);
    const head = (await run('git rev-parse HEAD')).out.trim();
    const hook = (s: string) => writeOwnerFile(page, '/scratch/.husky/pre-push', s);
    await hook('echo "$1 $2"\ncat\nnpm test\n');
    const rejected = await run('git push -u origin main');
    expect(rejected.exit, rejected.out).toBe(1);
    expect(rejected.out).toContain(
      `origin ${url}\nrefs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`,
    );
    expect(rejected.out).toContain(`checked ${head}`);
    expect(rejected.out).toContain('husky - pre-push script failed (code 3)');
    expect(requests).toEqual(['GET']);
    expect(refs()).toBe('');
    await hook('echo holding\nsleep 30\n');
    const stopped = await execLineKeys(page, 'git push origin main', [
      { after: 'holding', key: '\x03' },
    ]);
    expect(stopped.exit, stopped.out).toEqual({ code: null, signal: 'SIGINT' });
    expect(refs()).toBe('');
    expect(requests).toEqual(['GET', 'GET']);
    await hook('npm test\n');
    const sent = await run('rm reject && git push -u origin main');
    expect(sent.exit, sent.out).toBe(0);
    expect(sent.out).toContain(`checked ${head}`);
    expect(refs()).toBe(`refs/heads/main ${head}\n`);
    expect((await run('git config test.nested')).out).toBe('yes\n');
  } finally {
    await closeOwner(page);
    server.close();
    rmSync(projects, { recursive: true, force: true });
  }
});
