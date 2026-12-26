import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import type * as SealedFixture from './fixtures/sealed-playground-workbench.ts';

/** A build script kept in `scripts/`, started from the project root: its children start beside it. */
const FILES = {
  'scripts/build all/run.mjs': `import { exec, execFile, execSync, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
const cwd = new URL('.', import.meta.url);
console.log('exec', (await promisify(exec)('node step.cjs one && cat note.txt', { cwd })).stdout);
console.log('execFile', (await promisify(execFile)('node', ['step.cjs', 2], { cwd })).stdout);
console.log('execSync', execSync('node step.cjs three', { cwd, encoding: 'utf8' }));
await once(spawn('node', ['step.cjs', 'four'], { cwd, stdio: 'inherit' }), 'close');
const worker = fork(new URL('step.cjs', import.meta.url), { cwd: new URL('..', cwd) });
const [line] = await once(worker, 'message');
console.log('fork', line);
await once(worker, 'close');
console.log((await once(exec('node step.cjs', { cwd: cwd.href }), 'exit').catch((e) => e)).code);
try { exec(['node', 'step.cjs']); } catch (e) { console.log(e.code, e.message); }
const stop = new AbortController();
setTimeout(() => stop.abort(new Error('enough')), 5);
await sleep(60_000, null, { signal: stop.signal }).catch((e) => {
  if (e.code !== 'ABORT_ERR') throw e;
  console.log(e.name, e.cause.message);
});
`,
  'scripts/build all/step.cjs': `const line = require('node:path').basename(process.cwd()) + ' ' + process.argv.slice(2).join();
if (process.send) {
  process.send(line);
  process.disconnect();
} else console.log(line);
`,
  'scripts/build all/note.txt': 'beside the script\n',
};
const LINE = "node 'scripts/build all/run.mjs'";

function inNode(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'url-cwd-'));
  try {
    for (const [name, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), text);
    }
    return execFileSync(process.execPath, ['scripts/build all/run.mjs'], { cwd, encoding: 'utf8' });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('children start in a URL cwd from the terminal as in Node', async ({ page }) => {
  await gotoHarness(page);
  const out = await page.evaluate(
    async ({ fixtureUrl, files, line }) => {
      const fixture = (await import(/* @vite-ignore */ fixtureUrl)) as typeof SealedFixture;
      await fixture.openSealedWorkbenchFixture({
        workspaceId: 'child-process-url-cwd',
        persistence: 'ephemeral',
        plan: {
          kind: 'node-cli',
          id: 'scratch',
          starterId: 'child-process-url-cwd',
          templateId: 'child-process-url-cwd-v1',
          files: {
            '/package.json': '{"name":"url-cwd","private":true}\n',
            ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`/${k}`, v])),
          },
          firstMaterialization: { kind: 'install' },
          entryPath: '/scripts/build all/run.mjs',
        },
      });
      try {
        return (await fixture.executeProjectLine(line)).out;
      } finally {
        await fixture.closeSealedWorkbenchFixture();
      }
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, files: FILES, line: LINE },
  );
  const plain = (text: string) => stripVTControlCharacters(text).replaceAll('\r', '').trim();
  expect(plain(out)).toBe(plain(inNode()));
});
