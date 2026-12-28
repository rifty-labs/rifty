/**
 * ADR-0684 in the no-COI SDK: npm runs in the owner realm, which holds the image and its analysis
 * table; the three passes the table stands for run 0 times over npm's files, a guest-written `.js`
 * and a `node_modules` file still take them. Counted by V8's precise coverage of every Worker
 * (`../browser-unit/fixtures/worker-coverage.ts`), no product seam; `sha512Base64` counts the
 * table's lookups, so a run that loaded none of npm's files cannot pass for one that skipped them.
 */
import type { Page } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { freePort, watchWorkers } from '../browser-unit/fixtures/worker-coverage.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import { expect, test } from './fixtures/test.ts';

const port = await freePort();
test.use({ launchOptions: { args: [`--remote-debugging-port=${port}`] } });
test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium CDP');
});

const NAMES = ['detectSyntax', 'analyzeCjsSource', 'assertCjsFunctionBody', 'sha512Base64'];

/** Waits in the command on `https://hold.test/<argv[2]>`: its realm is read while it lives. A
 * running command's files cannot be read from the page, so the hold is a request the test answers. */
const HOLD = "fetch('https://hold.test/' + process.argv[2]).then((r) => r.text());\n";

// Node v24.16.0 with the image's npm 11.21.3 files at NPM_DIR prints these three lines (read
// 2026-12-26).
const GUEST = `const { AsyncLocalStorage } = require('node:async_hooks');
const npm = process.env.NPM_DIR ?? '/usr/local/lib/node_modules/npm';
const withTempDir = require(\`\${npm}/node_modules/@npmcli/fs/lib/with-temp-dir.js\`);
const shouldPrintPatch = require(\`\${npm}/node_modules/libnpmdiff/lib/should-print-patch.js\`);
const als = new AsyncLocalStorage();
(async () => {
  const seen = await als.run('kept', () => withTempDir('/tmp/x', async () => als.getStore()));
  console.log('als', seen);
  console.log(\`patch \${await shouldPrintPatch('a.png')} \${await shouldPrintPatch('a.js')}\`);
  console.log('dep', require('dep'));
  require('./hold.js');
})();
`;
const ALONE = "console.log('dep', require('dep'));\nrequire('./hold.js');\n";

type Run = { exitCode: number | null; stdout: string; stderr: string };

/** Requests the test answers later: `arrived(key)` once one came, `release(key)` answers it. */
function holds() {
  const waiting = new Map<
    string,
    {
      came: () => void;
      arrived: Promise<void>;
      go: Promise<void>;
      release: () => void;
    }
  >();
  const at = (key: string) => {
    let hold = waiting.get(key);
    if (hold === undefined) {
      const arrived = Promise.withResolvers<void>();
      const go = Promise.withResolvers<void>();
      hold = {
        came: arrived.resolve,
        arrived: arrived.promise,
        go: go.promise,
        release: go.resolve,
      };
      waiting.set(key, hold);
    }
    return hold;
  };
  return {
    /** Called by the route: resolves when the test releases `key`. */
    async reached(key: string) {
      const hold = at(key);
      hold.came();
      await hold.go;
    },
    arrived: (key: string) => at(key).arrived,
    release: (key: string) => at(key).release(),
  };
}

/** Runs `line` in `/app`; while it waits on `key`, `read` reads its realm. */
async function held<T>(
  page: Page,
  hold: ReturnType<typeof holds>,
  key: string,
  line: string,
  read: () => Promise<T>,
) {
  await page.evaluate((command) => {
    const g = globalThis as unknown as {
      __project: { run(l: string): { completion: Promise<unknown> } };
      __run?: Promise<unknown>;
    };
    g.__run = g.__project.run(command).completion;
  }, line);
  await hold.arrived(key);
  const value = await read();
  hold.release(key);
  const result = (await page.evaluate(
    () => (globalThis as unknown as { __run: Promise<unknown> }).__run,
  )) as Run;
  expect(result.exitCode, `${line}: ${result.stderr}`).toBe(0);
  return { value, out: result.stdout };
}

/** Writes in the page's sandbox (`__sandbox`). */
const write = (page: Page, path: string, text: string) =>
  page.evaluate(
    ({ path, text }) =>
      (
        globalThis as unknown as {
          __sandbox: { fs: { writeFile(p: string, t: string): Promise<void> } };
        }
      ).__sandbox.fs.writeFile(path, text),
    { path, text },
  );

test('npm’s files skip the three passes in the owner realm; guest files take them', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto('/no-coi-harness.html');
  const image = buildNpmImage();
  const hold = holds();
  await page
    .context()
    .route('**/npm.bin', (route) =>
      route.fulfill({ body: image, contentType: 'application/octet-stream' }),
    );
  await page.context().route('**/npm-registry/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/semver')) {
      await hold.reached('npm');
      return route.fulfill({
        json: {
          name: 'semver',
          'dist-tags': { latest: semver.version },
          versions: {
            [semver.version]: {
              ...semver,
              dist: { ...semver.dist, tarball: semver.dist.upstreamTarball },
            },
          },
        },
      });
    }
    if (url.pathname.endsWith('/semver-7.8.4.tgz'))
      return route.fulfill({
        path: 'tests/integration/fixtures/registry/semver-7.8.4.tgz',
      });
    return route.fulfill({ status: 404 });
  });
  await page.context().route('https://hold.test/**', async (route) => {
    await hold.reached(new URL(route.request().url()).pathname.slice(1));
    return route.fulfill({
      body: 'go',
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  const watch = await watchWorkers(port, '/no-coi-harness.html');
  try {
    await page.evaluate(
      async ({ root, origin, files }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const s = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: {
            namespace: 'npm-image-analysis',
            persistence: 'ephemeral',
          },
          toolchain: {
            // From sources: the calls are counted in files under `module-loader/`.
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
            npmImageUrl: '/npm.bin',
            registryUrl: '/npm-registry',
            registryOrigin: origin,
          },
        });
        for (const [path, text] of Object.entries(files)) await s.fs.writeFile(path, text);
        Object.assign(globalThis, {
          __sandbox: s,
          __project: s.project({ root: '/app' }),
        });
      },
      {
        root: process.cwd(),
        origin: new URL(registryUpstream({})).origin,
        files: {
          '/app/package.json': '{"name":"app","version":"1.0.0"}',
          '/app/x.js': GUEST,
          '/app/y.js': ALONE,
          '/app/hold.js': HOLD,
        },
      },
    );
    const calls = async () => {
      const { counts, loaders } = await watch.calls(NAMES, '/module-loader/');
      return { ...counts, loaded: loaders > 0 };
    };
    await calls();
    const npm = await held(page, hold, 'npm', 'npm install semver --no-audit --no-fund', calls);
    expect(npm.value).toMatchObject({
      detectSyntax: 0,
      analyzeCjsSource: 0,
      assertCjsFunctionBody: 0,
      loaded: true,
    });
    // One lookup (and digest) per npm file read: npm 11.21.3 loads ~540 of them.
    expect(npm.value.sha512Base64).toBeGreaterThan(300);

    await write(page, '/app/node_modules/dep/package.json', '{"name":"dep","version":"1.0.0"}');
    await write(page, '/app/node_modules/dep/index.js', "module.exports = 'dep';\n");
    await calls();
    const alone = await held(page, hold, 'y', 'node y.js y', calls);
    expect(alone.out).toBe('dep dep\n');
    // y.js, hold.js and node_modules/dep/index.js; the entry's text is detected twice (main's path).
    expect(alone.value).toEqual({
      detectSyntax: 4,
      analyzeCjsSource: 3,
      assertCjsFunctionBody: 3,
      sha512Base64: 0,
      loaded: true,
    });
    await calls();
    const guest = await held(page, hold, 'x', 'node x.js x', calls);
    expect(guest.out).toBe('als kept\npatch false true\ndep dep\n');
    // The image's with-temp-dir.js, should-print-patch.js and what they load add none.
    expect({ ...guest.value, sha512Base64: 0 }).toEqual(alone.value);
    expect(guest.value.sha512Base64).toBeGreaterThan(0);
  } finally {
    for (const key of ['npm', 'x', 'y']) hold.release(key);
    watch.close();
    await page.evaluate(() =>
      (globalThis as unknown as { __sandbox?: { dispose(): void } }).__sandbox?.dispose(),
    );
  }
});
