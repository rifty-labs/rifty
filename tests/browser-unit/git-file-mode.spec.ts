import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import type * as Fixture from './fixtures/sealed-playground-workbench.ts';

import { GIT_TEST, gitServer } from './git-server.ts';
test.use(GIT_TEST);

const run = async (page: Page, line: string) => {
  const { out, exit } = await execLine(page, line);
  expect(exit, `${line}\n${out}`).toBe(0);
  return out.replaceAll('\r\n', '\n');
};
const changes = (page: Page) =>
  page.evaluate(async (url) => {
    const f = (await import(/* @vite-ignore */ url)) as typeof Fixture;
    return (await f.currentSessionTools().scm.refresh()).changes;
  }, sealedWorkbenchFixtureUrl);

test('a template stays clean, SCM stages chmod and archive and OPFS preserve it', async ({
  page,
}) => {
  await gotoHarness(page);
  const boot = {
    workspaceId: 'git-mode',
    template: 'typescript',
    persistence: 'required',
  } as const;
  await bootOwner(page, boot);
  try {
    const clean = async () => {
      expect(await run(page, 'git status --porcelain')).toBe('');
      expect(await changes(page)).toEqual([]);
    };
    await clean();
    await run(
      page,
      "printf '#!/bin/sh\\necho ok\\n' >script.sh && git add script.sh && git commit -qm base && node -e \"require('fs').chmodSync('script.sh',0o755)\"",
    );
    expect(await run(page, 'git status -s')).toBe(' M script.sh\n');
    expect(await changes(page)).toEqual([{ path: '/script.sh', area: 'working', code: ' M' }]);
    await run(page, 'git config core.filemode false');
    await clean();
    await run(page, 'git config core.filemode true');
    await page.evaluate(async (url) => {
      const f = (await import(/* @vite-ignore */ url)) as typeof Fixture;
      await f.currentSessionTools().scm.stage('/script.sh');
    }, sealedWorkbenchFixtureUrl);
    expect(await changes(page)).toEqual([{ path: '/script.sh', area: 'staged', code: 'M ' }]);
    await run(page, 'git commit -qm executable');
    await clean();
    await page.evaluate(async (url) => {
      const f = (await import(/* @vite-ignore */ url)) as typeof Fixture;
      const tools = f.currentSessionTools();
      const saved = await tools.archive.export();
      const lost = await f.executeProjectLine(
        `node -e "require('fs').chmodSync('script.sh',0o644)" && git status -s`,
      );
      if (lost.exit || lost.out.trim() !== 'M script.sh') throw new Error(lost.out);
      await tools.archive.import(saved);
      await tools.awaitDurability();
    }, sealedWorkbenchFixtureUrl);
    await clean();
    expect(await run(page, 'test -x script.sh && ./script.sh')).toBe('ok\n');
    await closeOwner(page);
    await gotoHarness(page);
    await bootOwner(page, boot);
    await clean();
    expect(await run(page, 'test -x script.sh && ./script.sh')).toBe('ok\n');
  } finally {
    await closeOwner(page);
  }
});

test('an install with executable bins and a clone with an executable script are clean', async ({
  page,
}) => {
  const home = mkdtempSync(join(tmpdir(), 'rifty-git-mode-'));
  const server = gitServer(home);

  try {
    const host = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: home,
        env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
        stdio: 'pipe',
      });
    host('init', '-qb', 'main');
    writeFileSync(join(home, 'run.sh'), '#!/bin/sh\necho cloned\n', { mode: 0o755 });
    host('add', 'run.sh');
    host('-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'first');
    host('clone', '-q', '--bare', '.', 'up.git');
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing server address');
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'git-bin',
      persistence: 'ephemeral',
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'git-bin',
        templateId: 'browser-unit:git-bin',
        files: {
          '/package.json':
            '{"name":"bu-child-sync","private":true,"dependencies":{"husky":"9.1.7","shelljs":"0.10.0"}}\n',
          ...registryLockFile('/package-lock.json', 'bu-child-sync'),
          '/run.cjs': '',
          '/.gitignore': 'node_modules/\n',
        },
        firstMaterialization: { kind: 'install' },
        entryPath: '/run.cjs',
      },
    });
    await run(page, 'npm install');
    expect(await run(page, 'test -x node_modules/.bin/husky && git status --porcelain')).toBe('');
    expect(await changes(page)).toEqual([]);
    // Git needs a same-origin clone URL. localhost is the project's own loopback.
    const here = new URL(page.url());
    await writeOwnerFile(
      page,
      '/scratch/clone.cjs',
      `
const server=require('node:http').createServer(async (req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  const response=await fetch('https://git.test:${address.port}'+req.url,{
    method:req.method,
    headers:{'content-type':req.headers['content-type']||''},
    body:chunks.length?Buffer.concat(chunks):undefined
  });
  res.writeHead(response.status,{'content-type':response.headers.get('content-type')});
  res.end(Buffer.from(await response.arrayBuffer()));
});
server.listen(${here.port},'127.0.0.1',()=>{
  require('node:child_process').execFile('git',['clone','${here.origin}/up.git','copy'],(err)=>{
    server.close();
    if(err)throw err;
  });
});`,
    );
    await run(page, 'node clone.cjs');
    expect(await run(page, 'cd copy && git status -s && ./run.sh')).toBe('cloned\n');
    expect(
      await run(
        page,
        `node -e "require('fs').chmodSync('run.sh',0o644)" && git status -s && git add -A && git status -s`,
      ),
    ).toBe(' M run.sh\nM  run.sh\n');
  } finally {
    await closeOwner(page);

    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
