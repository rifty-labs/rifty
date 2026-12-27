// Without isolation too every write of a project reaches a watcher, in place and in a child process: a
// poll of `fs.watch` reads nothing until the owner's store was written (ADR-0701).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
// The program of `tests/browser-unit/watch-writes.spec.ts`; there are no threads here, and the page is
// refused while a command runs (`SandboxToolchainBusyError`): its writes are the last test's, under a server.
const WAYS =
  'self handle append truncate utimes wasi rename promise stream child sh mkdir cp mv rm chmod link git npm';
const RUN = `node watch.cjs ${WAYS}`;
const LINES = {
  'in place': RUN,
  'in a child': `node -e "require('child_process').spawn('${RUN}', { shell: true, stdio: 'inherit' })"`,
};

for (const [where, line] of Object.entries(LINES))
  test(`every write of a project reaches a watcher ${where}`, async ({ page }) => {
    const files: Record<string, string> = {
      'package.json': await readFile(
        join(root, 'tests/registry-locks/nocoi-callsites/package.json'),
        'utf8',
      ),
      ...registryLockFile('package-lock.json', 'nocoi-callsites'),
      'watch.cjs': await readFile(
        join(root, 'tests/browser-unit/fixtures/watch-writes/watch.cjs'),
        'utf8',
      ),
    };
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, files, line }) => {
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
        try {
          const project = sandbox.project({ root: '/watched' });
          for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
          return await project.run(line).completion;
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, line },
    );
    expect(observed.stdout.trim().split('\n'), observed.stderr).toEqual(
      WAYS.split(' ').map((way) => `heard ${way}`),
    );
    expect(observed.exitCode).toBe(0);
  });

test('the page writes while a server of the project watches', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    try {
      const binPath = '/watched/node_modules/.bin/watch';
      await sandbox.fs.mkdir('/watched/node_modules/.bin', { recursive: true });
      await sandbox.fs.writeFile('/watched/w-host', '1');
      await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../serve.cjs');\n");
      await sandbox.fs.writeFile(
        '/watched/serve.cjs',
        `const seen = [];
require('node:fs').watch('.', (event, name) => seen.push(event + ' ' + name));
require('node:http').createServer((_req, res) => res.end(seen.join())).listen(4817);
`,
      );
      const { previewUrl } = await sandbox.toolchain.startBin({
        cwd: '/watched',
        binPath,
        args: [],
        port: 4817,
      });
      const heard = async (event: string) => {
        while (!(await (await fetch(previewUrl)).text()).includes(event))
          await new Promise((resolve) => setTimeout(resolve, 50));
        return event;
      };
      await sandbox.fs.writeFile('/watched/w-host', '22');
      const written = await heard('change w-host');
      await sandbox.fs.rm('/watched/w-host');
      return [written, await heard('rename w-host')];
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(seen).toEqual(['change w-host', 'rename w-host']);
});
