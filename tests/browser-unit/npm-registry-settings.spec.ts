import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import {
  type Lines,
  TOKEN,
  playImageNpm,
  playPrivateRegistry,
  playProxyOfPage,
  playStoredKey,
} from './fixtures/npm-registry-settings/scenario.ts';

type Host = Partial<Parameters<typeof bootOwner>[1]>;
const opened =
  (page: Page, host: Host) =>
  async (files: Readonly<Record<string, string>>): Promise<Lines> => {
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'npm-registry-settings',
      template: 'hidden-empty',
      persistence: 'ephemeral',
      ...host,
    });
    await page.evaluate(
      async ({ url, files }) => {
        const f = await import(/* @vite-ignore */ url);
        for (const [name, text] of Object.entries(files))
          await f.writeProjectText(`/scratch/${name}`, text);
      },
      { url: sealedWorkbenchFixtureUrl, files },
    );
    return async (lines) => {
      const results = [];
      for (const line of lines) results.push(await execLine(page, line));
      return results;
    };
  };

test.afterEach(({ page }) => closeOwner(page));

test('a scope’s own registry: with its key, without CORS, moved, from ~/.npmrc', async ({
  page,
}) => {
  await playPrivateRegistry(page, opened(page, {}));
});

test('a proxy at a path of the page gets no key of the page’s host', async ({ page }) => {
  await playProxyOfPage(page, opened(page, {}));
});

test('the browser’s storage has the key in .npmrc alone', async ({ page }) => {
  const kept = { persistence: 'required', namespace: 'npm-registry-key' } as const;
  await playStoredKey(page, opened(page, kept), () => closeOwner(page));
});

const withImage = async (page: Page) => {
  const image = buildNpmImage();
  await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body: image }));
  return opened(page, {
    npmImageUrl: '/assets/npm.bin',
    npmImageMode: 'fallback',
    registryOrigin: 'https://registry.npmjs.org',
  });
};

test('npm of the image asks the registry of .npmrc: view, outdated, audit', async ({ page }) => {
  await playImageNpm(page, await withImage(page));
});

test('pgrep of a running npm of rifty has no key of its command line', async ({ page }) => {
  const answer = Promise.withResolvers<void>();
  await page.context().route('https://npm.acme.test/plain', async (route) => {
    await answer.promise;
    await route.abort();
  });
  const lines = await opened(
    page,
    {},
  )({
    'package.json': '{"name":"app","version":"1.0.0"}',
    'run.cjs': "require('child_process').exec(process.argv.slice(2).join(' '), () => {});\n",
    'ps.cjs': "console.log(require('child_process').execFileSync('ps', { encoding: 'utf8' }));\n",
  });
  const words = `--//npm.acme.test/:_authToken=${TOKEN} install plain --registry https://npm.acme.test/`;
  try {
    for (const line of [`npm ${words} &`, `node run.cjs npm ${words} &`]) {
      const running = page.waitForRequest('https://npm.acme.test/plain');
      await execLineKeys(page, line, []);
      await running;
    }
    const [listed, ...byPs] = await lines(['pgrep -af npm', 'ps', 'node ps.cjs']);
    const npm = 'npm install plain https://npm.acme.test/';
    expect(listed!.out.replace(/^\d+ /gm, '')).toBe(
      [npm, 'node run.cjs npm ***', '/bin/sh -c npm ***', npm, ''].join('\n'),
    );
    for (const { out } of byPs)
      expect(out.match(/npm.*/g)).toEqual(['npm install pla', 'npm install pla']);
  } finally {
    answer.resolve();
  }
});

test('pgrep of a running npm of the image has no key of its command line', async ({ page }) => {
  const answer = Promise.withResolvers<void>();
  // Both run until `pgrep` has read them.
  await page.context().route('https://npm.acme.test/plain', async (route) => {
    await answer.promise;
    await route.abort();
  });
  const lines = await (await withImage(page))({
    // No spinner: a frame of a running npm may come into what the terminal shows for `pgrep`.
    '.npmrc': 'registry=https://npm.acme.test/\nfetch-retries=0\nprogress=false\n',
  });
  try {
    for (const by of ['=', ' ']) {
      const running = page.waitForRequest('https://npm.acme.test/plain');
      const line = `npm view plain version --//npm.acme.test/:_authToken${by}${TOKEN} &`;
      await execLineKeys(page, line, []);
      await running;
    }
    const listed = (await lines(['pgrep -af plain']))[0]!.out;
    // npm's own title (`npm-process-title.parity.test.ts`).
    expect(listed).toMatch(/^\d+ npm view plain version\n\d+ npm view plain version\n$/);
  } finally {
    answer.resolve();
  }
});
