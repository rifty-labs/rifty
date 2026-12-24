// Without COI a child process with a listening server lives until the server closes or a signal
// ends it, and answers the other processes on its port, as in Node: `concurrently` runs a server
// beside its client.
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Page } from '@playwright/test';
import { exitListenerJobCases } from '../browser-unit/fixtures/exit-listener-jobs-programs.ts';
import { registryLock } from '../registry-locks/locks.ts';
import { childServerFiles } from './fixtures/child-server-programs.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

interface Run {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/** Live Node beside it: the same files, the same line, its own npm install. */
async function onNode(files: Record<string, string>, line: string, install?: string): Promise<Run> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-child-servers-'));
  const run = (command: string, timeout: number) =>
    new Promise<Run>((done) => {
      const env = {
        NO_COLOR: '1',
        HOME: cwd,
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        npm_config_update_notifier: 'false',
      };
      execFile('/bin/sh', ['-c', command], { cwd, timeout, env }, (error, out, err) =>
        done({ code: error ? ((error.code as unknown as number) ?? null) : 0, out, err }),
      );
    });
  try {
    for (const [path, body] of Object.entries(files)) await writeFile(join(cwd, path), body);
    if (install !== undefined) expect(await run(install, 180_000)).toMatchObject({ code: 0 });
    return await run(line, 30_000);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function onRifty(
  page: Page,
  files: Record<string, string>,
  line: string,
  install?: string,
): Promise<Run & { readonly status: string; readonly coi: boolean }> {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files, line, install }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      Reflect.set(globalThis, 'childServersSandbox', sandbox);
      const project = sandbox.project({ root: '/app' });
      for (const [path, body] of Object.entries(files)) await project.fs.writeFile(path, body);
      if (install !== undefined) {
        const installed = await project.run(install).completion;
        if (installed.exitCode !== 0) throw new Error(`install: ${installed.stderr}`);
      }
      const run = await project.run(line).completion;
      return {
        status: run.status,
        code: run.exitCode,
        out: run.stdout,
        err: run.stderr + (run.error?.message ?? ''),
        coi: crossOriginIsolated,
      };
    },
    { root, files, line, install },
  );
  // Only the SDK's own Worker is left: no child outlives the command.
  await expect.poll(() => page.workers().length).toBe(1);
  await page.evaluate(() => Reflect.get(globalThis, 'childServersSandbox').dispose());
  return result;
}

for (const entry of ['spawn', 'close', 'net', 'fork', 'exit', 'parent-server']) {
  test(`no-COI: a server and its client in two processes, ${entry}.cjs`, async ({ page }) => {
    test.setTimeout(120_000);
    const node = await onNode(childServerFiles, `node ${entry}.cjs`);
    expect(node.out, node.err).toMatch(/from \/|net/);
    const rifty = await onRifty(page, childServerFiles, `node ${entry}.cjs`);
    expect(rifty).toMatchObject({ ...node, status: 'exited', coi: false });
  });
}

test('no-COI: npm run dev with concurrently: a server beside its client', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const lock = registryLock('nocoi-concurrently');
  const files = {
    ...childServerFiles,
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      private: true,
      scripts: { dev: 'concurrently -k -s first "node server.js" "node client.js"' },
      dependencies: { concurrently: '9.2.5' },
    }),
    ...(lock === undefined ? {} : { 'package-lock.json': lock }),
  };
  const npm = `npm ${lock === undefined ? 'install' : 'ci'} --no-audit --no-fund --registry ${baseURL}/npm-registry/`;
  const node = await onNode(files, 'npm run dev', npm);
  expect(node.out).toContain('from /client');
  const rifty = await onRifty(page, files, 'npm run dev', 'npm install');
  // npm's own banner aside (`npm-client/npm-run-script-banner`).
  const plain = (run: Run) => ({
    ...run,
    out: stripVTControlCharacters(run.out).replace(/^[\s\S]*?> concurrently .*\s+/, ''),
  });
  expect(plain(rifty)).toMatchObject({ ...plain(node), status: 'exited', coi: false });
});

test('no-COI: a bin that ends with its server open closes the port; one that listens runs on', async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Node: two processes, one after the other. The second asks from a child of its own.
  const files = {
    'left.cjs': `require('node:http').createServer((q, s) => s.end('left')).listen(4575, () => process.exit(5));`,
    'ask.cjs': `require('node:http').get('http://localhost:4575', (r) => { r.resume(); console.log('answered'); }).on('error', (e) => console.log(e.code));`,
    'next.cjs': `require('node:child_process').execFile('node', ['ask.cjs'], (e, out) => { process.exitCode = out.trim() === 'ECONNREFUSED' ? 3 : 7; });`,
    'serve.cjs': `const s = require('node:http').createServer((q, r) => r.end()).listen(4575, () => setTimeout(() => s.close(() => { process.exitCode = 4; }), 300));`,
  };
  const names = ['left', 'next', 'serve'];
  const node = await onNode(files, names.map((name) => `node ${name}.cjs; echo $?`).join('; '));
  expect(node.out).toBe('5\n3\n4\n');
  await page.goto('/no-coi-harness.html');
  const codes = await page.evaluate(
    async ({ root, files, names }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      await sandbox.fs.mkdir('/app/node_modules/.bin', { recursive: true });
      for (const [path, body] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${path}`, body);
      const codes: number[] = [];
      for (const name of names) {
        const binPath = `/app/node_modules/.bin/${name}`;
        await sandbox.fs.writeFile(binPath, `#!/usr/bin/env node\nimport('../../${name}.cjs');\n`);
        codes.push((await sandbox.toolchain.runBin({ cwd: '/app', binPath, args: [] })).exitCode);
      }
      sandbox.dispose();
      return codes;
    },
    { root, files, names },
  );
  expect(`${codes.join('\n')}\n`).toBe(node.out);
});

test("no-COI: what a child's 'exit' listener queues, and a file a command's one writes", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const found = exitListenerJobCases.find((testCase) => testCase.name === 'spawn');
  if (found === undefined) throw new Error('no spawn case');
  const line = 'node spawn-jobs.cjs && node job-file.cjs && cat saved.txt';
  const node = await onNode(found.files, line);
  expect(node.out).toMatch(/L\|status 4[\s\S]*saved$/);
  const rifty = await onRifty(page, found.files, line);
  expect(rifty).toMatchObject({ ...node, status: 'exited', coi: false });
});
