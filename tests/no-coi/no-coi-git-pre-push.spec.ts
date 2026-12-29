import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GIT_TEST, gitServer } from '../browser-unit/git-server.ts';

// git.test maps to the local HTTP/2 server with Chromium's resolver rules.
test.use(GIT_TEST);
test.skip(({ browserName }) => browserName !== 'chromium');
test('a no-COI Node program pushes through a rejecting then passing hook', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-push-'));
  const up = join(dir, 'up.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', up]);
  execFileSync('git', ['-C', up, 'config', 'http.receivepack', 'true']);
  const server = gitServer(dir);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `https://git.test:${(server.address() as AddressInfo).port}/up.git`;
  const program = `const {promisify}=require('node:util');
const git=promisify(require('node:child_process').execFile).bind(null,'git');
const fs=require('node:fs');
(async()=>{
 await git(['init','-q']);
 await git(['remote','add','origin','${url}']);
 await git(['add','run.cjs']);
 await git(['commit','-qm','test']);
 fs.mkdirSync('.git/hooks',{recursive:true});
 const hook='.git/hooks/pre-push';
 fs.writeFileSync(hook,'#!/bin/sh\\necho "$1 $2"\\ncat\\nexit 3\\n',{mode:0o755});
 try{await git(['push','origin','main:blocked']);}
 catch(e){console.log(e.code,e.stdout.trim());}
 fs.writeFileSync(hook,'#!/bin/sh\\necho checked\\n');
 console.log((await git(['push','origin','main'])).stdout.trim());
})();`;
  try {
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, program }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          await sandbox.fs.mkdir('/project', { recursive: true });
          await sandbox.fs.writeFile('/project/run.cjs', program);
          const { exitCode, stdout, stderr } = await sandbox
            .project({ root: '/project' })
            .run('node run.cjs').completion;
          return { exitCode, stdout, stderr };
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd().replaceAll('\\', '/'), program },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const refs = execFileSync(
      'git',
      ['-C', up, 'for-each-ref', '--format=%(refname) %(objectname)'],
      { encoding: 'utf8' },
    ).trim();
    expect(refs, result.stdout).toMatch(/^refs\/heads\/main [0-9a-f]{40}$/);
    expect(result.stdout).toBe(
      `1 origin ${url}\n${refs} refs/heads/blocked ${'0'.repeat(40)}\nchecked\n`,
    );
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
