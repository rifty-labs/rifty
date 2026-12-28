import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test.ts';

// ADR-0731. The twin with a table of ports: `tests/browser-unit/port-owner.spec.ts`.
const root = process.cwd().replaceAll('\\', '/');
const program = fileURLToPath(new URL('./fixtures/port-owner.mjs', import.meta.url));
const options = {
  requireCrossOriginIsolation: false,
  serviceWorkerUrl: '/sw.js',
  toolchain: {
    workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
  },
};

/** The first of five ports free on this machine, for the real Node. */
async function freePorts(): Promise<number> {
  for (;;) {
    const first = createServer().listen(0);
    await once(first, 'listening');
    const { port } = first.address() as AddressInfo;
    const rest = [1, 2, 3, 4].map((i) => createServer().listen(port + i));
    const free = await Promise.allSettled(rest.map((server) => once(server, 'listening')));
    for (const server of [first, ...rest]) server.close();
    if (free.every(({ status }) => status === 'fulfilled')) return port;
  }
}

test('no-COI: who has a port while its owner computes, closes or is killed: as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const node = await promisify(execFile)(process.execPath, [program, String(await freePorts())]);
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, options, source }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({ ...options, storage: { persistence: 'ephemeral' } });
      try {
        const project = sandbox.project({ root: '/app' });
        await project.fs.writeFile('port-owner.mjs', source);
        const run = await project.run('node port-owner.mjs 4720').completion;
        return { stdout: run.stdout, exitCode: run.exitCode, stderr: run.stderr };
      } finally {
        await sandbox.dispose();
      }
    },
    { root, options, source: readFileSync(program, 'utf8') },
  );
  // Linux refuses both of two that listen at one moment: 3 of 5000 rounds, Node 24.16, 2026-12-28.
  // rifty may not.
  const stdout = node.stdout.replace(' EADDRINUSE and EADDRINUSE', '');
  expect(rifty).toEqual({ stdout, exitCode: 0, stderr: '' });
});

// #1830: the claim was won while the relaunched resident, which had just answered, computed.
test('no-COI: a resident relaunched by restart() has its port while it computes', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, options }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = (namespace: string) =>
        createSandbox({ ...options, storage: { namespace, persistence: 'required' } });
      const sandbox = await open('port-owner-restart');
      const other = await open('port-owner-other');
      try {
        const binPath = '/res/node_modules/.bin/serve';
        await sandbox.fs.writeFile(
          '/res/serve.cjs',
          `require('node:http').createServer((q, s) => s.end('served', () => {
            if (q.url === '/compute') setTimeout(() => { for (const end = Date.now() + 1000; Date.now() < end;); });
          })).listen(5194);`,
        );
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../serve.cjs');\n");
        await sandbox.toolchain.startBin({ cwd: '/res', binPath, args: [], port: 5194 });
        await sandbox.restart({ preview: { src: '' } });
        let out = '';
        other.runtime.on((event: { type: string; chunk: string }) => {
          if (event.type === 'stdout') out += event.chunk;
        });
        const ran = await other.runtime.eval(`
          const answer = await (await fetch('http://127.0.0.1:5194/compute')).text();
          await new Promise((resolve) => setTimeout(resolve, 50));
          const bound = await new Promise((resolve) => {
            const server = require('node:http').createServer().once('error', (err) => resolve(err.code));
            server.listen(5194, () => server.close(() => resolve('listening')));
          });
          console.log(answer, bound);`);
        return ran.ok ? out : ran.error.message;
      } finally {
        await Promise.all([sandbox.dispose(), other.dispose()]);
      }
    },
    { root, options },
  );
  expect(seen).toBe('served EADDRINUSE\n');
});

// Declared (backlog ports-shared-by-tabs): two projects, one set of ports.
test('no-COI: a port of one tab is taken in another tab of the origin, until it closes', async ({
  page,
  context,
}) => {
  const listen = async (tab: Page) => {
    await tab.goto('/no-coi-harness.html');
    return () =>
      tab.evaluate(
        async ({ root, options }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const sandbox = await createSandbox({
            ...options,
            storage: { persistence: 'ephemeral' },
          });
          let out = '';
          sandbox.runtime.on((event: { type: string; chunk: string }) => {
            if (event.type === 'stdout') out += event.chunk;
          });
          await sandbox.runtime.eval(`
            await new Promise((resolve) => require('node:http').createServer()
              .on('error', (err) => resolve(console.log(err.code)))
              .listen(4730, () => resolve(console.log('listening'))));`);
          return out;
        },
        { root, options },
      );
  };
  const second = await context.newPage();
  const [here, there] = [await listen(page), await listen(second)];
  expect(await here()).toBe('listening\n');
  expect(await there()).toBe('EADDRINUSE\n');
  await page.close();
  expect(await there()).toBe('listening\n');
});
