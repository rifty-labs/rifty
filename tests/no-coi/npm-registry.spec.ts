import type { Page } from '@playwright/test';
import { registryTable } from '../browser-unit/fixtures/npm-registry.ts';
import { socketTable } from '../browser-unit/fixtures/registry-socket.ts';
import { STEP_URL, UNPACK } from '../browser-unit/fixtures/zlib-scenario.ts';
import { expect, test } from './fixtures/test.ts';

test('original npm registry client over HTTPS in the SDK worker', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  await registryTable(page, (args) => run(page, args));
});
for (const scheme of ['http', 'https']) {
  test(`original Undici 7.26 over registry ${scheme}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium transport');
    await socketTable(page, scheme, run);
  });
}
async function run(page: Page, args: string) {
  await page.goto('/no-coi-harness.html');
  return await page.evaluate(
    async ({ root, args, url, unpack }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          registryOrigin: args.split(' ')[0],
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await sandbox.fs.writeFile('/ss/npm.bin', body);
        await sandbox.fs.writeFile('/ss/unpack.cjs', unpack);
        const ready = await sandbox.project({ root: '/ss' }).run('node unpack.cjs npm.bin npm')
          .completion;
        if (ready.exitCode !== 0) throw Error(ready.stderr);
        const result = await sandbox.project({ root: '/ss/npm' }).run(`node probe.cjs ${args}`)
          .completion;
        if (result.exitCode !== 0) throw Error(result.stderr || result.stdout);
        return result.stdout + result.stderr;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), args, unpack: UNPACK, url: `${STEP_URL}npm` },
  );
}

// The stock child entry installs the host's registry route (ADR-0622: its installer is a stated
// argument): a forked child's request to the registry origin reaches the host's registry base.
test('a forked child routes the host registry origin to its base', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          // No such host: only the route reaches it.
          registryOrigin: 'https://registry.rifty.invalid',
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile(
          '/reg/child.cjs',
          `require('node:https').get('https://registry.rifty.invalid/nanoid/-/nanoid-3.3.18.tgz', (res) => {
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => console.log(res.statusCode, Buffer.concat(chunks).subarray(0, 2).toString('hex')));
}).on('error', (error) => console.log('error', error.message));
`,
        );
        await sandbox.fs.writeFile(
          '/reg/parent.cjs',
          "require('node:child_process').fork('./child.cjs').on('close', (code) => { process.exitCode = code; });\n",
        );
        const run = await sandbox.project({ root: '/reg' }).run('node parent.cjs').completion;
        return { exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd() },
  );
  // A gzip tarball (nanoid's, in a committed lock: tests/registry-locks/nocoi-nanoid).
  expect(result).toEqual({ exitCode: 0, stdout: '200 1f8b\n', stderr: '' });
});
