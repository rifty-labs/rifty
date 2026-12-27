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
    'run.cjs': "require('child_process').execFile('npm', process.argv.slice(2), () => {});\n",
  });
  const words = `install plain --registry https://npm.acme.test/ --//npm.acme.test/:_authToken=${TOKEN}`;
  try {
    for (const line of [`npm ${words} &`, `node run.cjs ${words} &`]) {
      const running = page.waitForRequest('https://npm.acme.test/plain');
      await execLineKeys(page, line, []);
      await running;
    }
    const listed = (await lines(['pgrep -af "^npm install"']))[0]!.out;
    expect(listed).toMatch(
      /^\d+ npm install plain https:\/\/npm\.acme\.test\/\n\d+ npm install plain https:\/\/npm\.acme\.test\/\n$/,
    );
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
    '.npmrc': 'registry=https://npm.acme.test/\nfetch-retries=0\n',
  });
  try {
    for (const by of ['=', ' ']) {
      const running = page.waitForRequest('https://npm.acme.test/plain');
      const line = `npm view plain version --//npm.acme.test/:_authToken${by}${TOKEN} &`;
      await execLineKeys(page, line, []);
      await running;
    }
    const listed = (await lines(['pgrep -af plain']))[0]!.out;
    expect(listed).not.toContain(TOKEN);
    expect(listed).toContain(' npm view plain version --//npm.acme.test/:_authToken=***\n');
    expect(listed).toContain(' npm view plain version --//npm.acme.test/:_authToken ***\n');
  } finally {
    answer.resolve();
  }
});
