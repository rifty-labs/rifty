import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

// Chromium hands a released Web Lock out only in a later task, Node at once: this needs a browser.
test('commit -a, -i and paths with a message hook and no pre-commit', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'git-message-hook',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(
      page,
      '/scratch/hook.cjs',
      `const fs = require('node:fs');
for (const name of ['commit-msg', 'prepare-commit-msg']) fs.rmSync('.git/hooks/' + name, { force: true });
fs.mkdirSync('.git/hooks', { recursive: true });
fs.writeFileSync('.git/hooks/' + process.argv[2], '#!/bin/sh\\necho ran\\n', { mode: 0o755 });`,
    );
    await writeOwnerFile(
      page,
      '/scratch/child.cjs',
      `const { spawnSync } = require('node:child_process');
const { status, stderr } = spawnSync('git', process.argv.slice(2), { encoding: 'utf8' });
process.stderr.write(stderr);
process.exitCode = status;`,
    );
    const setup =
      'git init -q && git config user.name T && git config user.email t@example.invalid && echo 0 >a && git add a && git commit -qm base';
    expect((await execLine(page, setup)).exit).toBe(0);
    for (const phase of ['commit-msg', 'prepare-commit-msg']) {
      expect((await execLine(page, `node hook.cjs ${phase}`)).exit).toBe(0);
      for (const git of ['git', 'node child.cjs'])
        for (const args of ['-qam x', '-qim x a', '-qm x a']) {
          const { exit, out } = await execLine(page, `echo q >>a; ${git} commit ${args}`);
          expect.soft([exit, out.trim()], `${phase}: ${git} commit ${args}`).toEqual([0, 'ran']);
        }
    }
  } finally {
    await closeOwner(page);
  }
});

test('killing a Worker in pre-commit leaves the index usable [fault: torn-state]', async ({
  page,
}) => {
  await gotoHarness(page);
  const moduleUrl = `/@fs${process.cwd()}/tests/browser-unit/fixtures/git-index-worker.ts?worker&url`;
  const result = await page.evaluate(async (url) => {
    const workerUrl = (await import(/* @vite-ignore */ url)).default;
    const run = (arg: string) =>
      new Promise<string>((resolve, reject) => {
        const worker = new Worker(workerUrl, { type: 'module' });
        worker.onmessage = ({ data }) => {
          worker.terminate();
          if (data?.error) reject(new Error(data.error));
          else resolve(data);
        };
        worker.onerror = (e) => {
          worker.terminate();
          reject(new Error(e.message));
        };
        worker.postMessage(arg);
      });
    const file = await run('start');
    if (!file.startsWith('/r/.git/next-index-')) throw new Error(file);
    return run(file);
  }, moduleUrl);
  expect(result).toEqual({ before: 'base\n M a\n', after: 'next\nbase\n', stale: 128, left: true });
});

test('Ctrl+C during pre-commit leaves the original index and releases the writer [fault: torn-state]', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'git-cancel-commit',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(
      page,
      '/scratch/setup.cjs',
      `const fs=require('node:fs');
fs.mkdirSync('.git/hooks',{recursive:true});
fs.writeFileSync('.git/hooks/pre-commit','#!/bin/sh\\nif test -f stop; then echo holding; sleep 30; fi\\n',{mode:0o755});`,
    );
    const setup = await execLine(
      page,
      'git init -q && echo base >a && git add a && git commit -qm base && echo staged >a && git add a && echo edit >a && touch stop && node setup.cjs',
    );
    expect(setup.exit, setup.out).toBe(0);
    const { exit, out } = await execLineKeys(page, 'git commit -qam cancelled', [
      { after: 'holding', key: '\x03' },
    ]);
    expect(exit, out).toEqual({ code: null, signal: 'SIGINT' });
    const after = await execLine(
      page,
      'git show HEAD:a && git show :a && cat a && rm stop && git commit -qam next && git show HEAD:a',
    );
    expect([after.exit, after.out.replaceAll('\r\n', '\n')]).toEqual([
      0,
      'base\nstaged\nedit\nedit\n',
    ]);
  } finally {
    await closeOwner(page);
  }
});
