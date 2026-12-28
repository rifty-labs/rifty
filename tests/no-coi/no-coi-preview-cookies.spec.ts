/** `tests/browser-unit/preview-cookies.spec.ts` without cross-origin isolation, through the SDK. */
import { readFileSync } from 'node:fs';
import {
  COOKIE_SERVER,
  PLAIN_SERVER,
  proveAuthJs,
  proveLogins,
  provePlain,
  proveRequests,
  proveSecondTab,
  proveSocketIo,
  visitPlain,
} from '../browser-unit/fixtures/preview-cookies.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { type Page, expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

async function openProject(page: Page, files: Record<string, string>, packages = true) {
  const project = packages
    ? {
        '/package.json': readFileSync(
          new URL('../registry-locks/nocoi-preview-logins/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'nocoi-preview-logins'),
      }
    : {};
  const sandbox = await page.evaluateHandle(
    async ({ root, files, packages }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      for (const [path, text] of Object.entries(files))
        await sandbox.fs.writeFile(`/app${path}`, text);
      if (packages) await sandbox.toolchain.install({ cwd: '/app', registryUrl: '/npm-registry' });
      return sandbox;
    },
    { root, files: { ...project, ...files }, packages },
  );
  const bin = (name: string) => `/app/node_modules/.bin/${name}`;
  return {
    write: (path: string, text: string) =>
      sandbox.evaluate((sandbox, [path, text]) => sandbox.fs.writeFile(path, text), [
        `/app${path}`,
        text,
      ] as const),
    run: (name: string, args: string[]) =>
      sandbox.evaluate(
        async (sandbox, input) => {
          const { exitCode } = await sandbox.toolchain.runBin(input);
          if (exitCode !== 0) throw new Error(`exit ${exitCode}`);
        },
        { cwd: '/app', binPath: bin(name), args },
      ),
    serve: (name: string, args: string[], port: number): Promise<string> =>
      sandbox.evaluate(
        async (sandbox, input) => (await sandbox.toolchain.startBin(input)).previewUrl,
        { cwd: '/app', binPath: bin(name), args, port },
      ),
    dispose: () => sandbox.evaluate((sandbox) => sandbox.dispose()),
  };
}

test('express-session, passport, a login by redirects, Auth.js, socket.io', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/no-coi-harness.html');
  const project = await openProject(page, {
    '/server.mjs': COOKIE_SERVER,
    '/node_modules/.bin/server': "#!/usr/bin/env node\nimport('../../server.mjs');\n",
  });
  try {
    const url = await project.serve('server', ['5173'], 5173);
    await test.step('requests', () => proveRequests(page, url));
    await test.step('logins', () => proveLogins(page, url));
    await test.step('socket.io', () => proveSocketIo(page, url));
    await test.step('Auth.js', () => proveAuthJs(page, url));
    await test.step('second tab', () => proveSecondTab(page, url));
  } finally {
    await project.dispose();
  }
});

const PLAIN = {
  '/server.mjs': PLAIN_SERVER,
  '/node_modules/.bin/server': "#!/usr/bin/env node\nimport('../../server.mjs');\n",
};

test('as on localhost: redirects, credentials, sockets, another site', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const project = await openProject(page, PLAIN, false);
  try {
    const url = await project.serve('server', ['5173', '5174'], 5173);
    await provePlain(page, url, url.replace('5173', '5174'));
  } finally {
    await project.dispose();
  }
});

/** A page has one sandbox at a time: here they follow each other on one port. */
test('another project has cookies of its own', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const visit = async (cookie: string) => {
    const project = await openProject(page, PLAIN, false);
    try {
      return await visitPlain(page, await project.serve('server', ['5173'], 5173), cookie);
    } finally {
      await project.dispose();
    }
  };
  expect(await visit('of=one')).toEqual(['-', '-', 'of=one']);
  expect(await visit('of=other')).toEqual(['-', '-', 'of=other']);
});
