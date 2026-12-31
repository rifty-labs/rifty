/** `tests/browser-unit/preview-page-address.spec.ts` without cross-origin isolation, through the SDK. */
import { readFileSync } from 'node:fs';
import {
  REACT_ROUTER,
  pageAddressFiles,
  proveBlankClaimsNothing,
  proveBlockedScript,
  proveEvidenceIsSpent,
  proveFirstRequest,
  proveForgeryFails,
  proveForms,
  proveFramesAndWorkers,
  proveFramesAtOnce,
  proveFramework,
  proveHostKeepsItsOwn,
  proveLateAddresses,
  proveLinkMenu,
  proveLoadingFrames,
  proveLocalhostAddresses,
  proveNavigations,
  proveNoReferrer,
  provePageStart,
  provePopups,
  proveRedirects,
  proveRestartedWorkerWaits,
  proveReturn,
  proveRouters,
  proveSavedFileClaimsNothing,
  proveSentOnWindows,
} from '../browser-unit/fixtures/page-address.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { type Page, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

async function openProject(page: Page, files: Record<string, string>, packages = true) {
  await page.goto('/no-coi-harness.html');
  return openSandbox(page, files, packages, 'preferred');
}

async function openSandbox(
  page: Page,
  files: Record<string, string>,
  packages: boolean,
  persistence: 'preferred' | 'ephemeral',
) {
  const project = packages
    ? {
        '/package.json': readFileSync(
          new URL('../registry-locks/nocoi-page-address/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'nocoi-page-address'),
      }
    : {};
  const sandbox = await page.evaluateHandle(
    async ({ root, files, packages, persistence }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      for (const [path, text] of Object.entries(files))
        await sandbox.fs.writeFile(`/app${path}`, text);
      if (packages) await sandbox.toolchain.install({ cwd: '/app', registryUrl: '/npm-registry' });
      return sandbox;
    },
    { root, files: { ...project, ...files }, packages, persistence },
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

const SERVER = {
  '/server.mjs': pageAddressFiles('')['/server.mjs'] as string,
  '/node_modules/.bin/server': "#!/usr/bin/env node\nimport('../../server.mjs');\n",
};

test('a restarted Service Worker waits for the port of a page’s second sandbox', async ({
  page,
}) => {
  const first = await openProject(page, SERVER, false);
  const second = await openSandbox(page, SERVER, false, 'ephemeral');
  try {
    const url = await first.serve('server', ['5173'], 5173);
    const otherUrl = await second.serve('server', ['3000'], 3000);
    await proveRestartedWorkerWaits(page, url, otherUrl);
  } finally {
    await first.dispose();
    await second.dispose();
  }
});

test('every way to a page of a node:http program, beside the host’s own', async ({ page }) => {
  test.setTimeout(240_000);
  const project = await openProject(page, SERVER, false);
  try {
    const url = await project.serve('server', ['5173'], 5173);
    await test.step('start', () => provePageStart(page, url));
    await test.step('navigations', () => proveNavigations(page, url));
    await test.step('frames, workers', () => proveFramesAndWorkers(page, url));
    await test.step('frames at once', () => proveFramesAtOnce(page, url));
    await test.step('saved file', () => proveSavedFileClaimsNothing(page, url));
    await test.step('late addresses', () => proveLateAddresses(page, url));
    await test.step('evidence is spent', () => proveEvidenceIsSpent(page, url));
    await test.step('windows sent on', () => proveSentOnWindows(page, url));
    await test.step('redirects', () => proveRedirects(page, url));
    await test.step('popups', () => provePopups(page, url));
    await test.step('host', () => proveHostKeepsItsOwn(page, url));
    await test.step('no referrer', () => proveNoReferrer(page, url));
    await test.step('loading frames', () => proveLoadingFrames(page, url));
    await test.step('link menu', () => proveLinkMenu(page, url));
    await test.step('return', () => proveReturn(page, url));
    await test.step('blank', () => proveBlankClaimsNothing(page, url));
    await test.step('first request', () => proveFirstRequest(page, url));
    await test.step('forgery', () => proveForgeryFails(page, url));
    await test.step('CSP', () => proveBlockedScript(page, url));
  } finally {
    await project.dispose();
  }
});

test('a page names its server and a neighbour by http://localhost:<port>', async ({ page }) => {
  test.setTimeout(120_000);
  const project = await openProject(page, SERVER, false);
  try {
    await proveLocalhostAddresses(page, await project.serve('server', ['5173', '3000'], 5173));
  } finally {
    await project.dispose();
  }
});

// Vite 7 here: no Vite 8 and no Next without COI (compat/lightningcss.md, incompatible-packages.md).
test('React Router, Vue Router and TanStack Router match it under Vite, and Vite reloads a nested page', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const project = await openProject(page, pageAddressFiles('spa/'));
  try {
    await proveRouters(page, await project.serve('vite', [], 5173), project.write);
  } finally {
    await project.dispose();
  }
});

// The template's `dev`, as an embedder starts it: the CLI serves from a child started with
// `--conditions=development`, under startBin's default limit (#1816).
// TEMP (G08 measurement, removed next commit): five starts, each time logged even when red.
for (const n of [1, 2, 3, 4, 5])
  test(`a React Router framework app hydrates at it, in dev #${n}`, async ({ page }) => {
    test.setTimeout(240_000);
    const project = await openProject(page, pageAddressFiles('framework/'));
    try {
      const t0 = Date.now();
      const url = await test.step('start', () =>
        project.serve('react-router', ['dev'], 5173).finally(() => {
          console.log(`G08-START n=${n} ${Date.now() - t0} ms`);
        }));
      await proveFramework(page, url, REACT_ROUTER);
      await proveForms(page, `${url}word`, ['submit', 'click']);
    } finally {
      await project.dispose();
    }
  });

test('a React Router framework app hydrates at it, built', async ({ page }) => {
  test.setTimeout(240_000);
  const project = await openProject(page, pageAddressFiles('framework/'));
  try {
    await project.run('react-router', ['build']);
    const url = await project.serve('react-router-serve', ['./build/server/index.js'], 3000);
    await proveFramework(page, url, REACT_ROUTER);
    await proveForms(page, `${url}word`, ['submit', 'click']);
  } finally {
    await project.dispose();
  }
});
