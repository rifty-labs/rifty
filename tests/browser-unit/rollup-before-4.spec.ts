import { expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import { bootOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/**
 * Rollup before 4 is plain JavaScript and installs as published. Expected bytes: Node v24.16.0
 * over the same versions (2026-12-23).
 */
async function installed(
  page: import('@playwright/test').Page,
  scenario: string,
  dependencies: Record<string, string>,
  files: Record<string, string>,
) {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: scenario,
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  await writeOwnerFile(
    page,
    '/scratch/package.json',
    JSON.stringify({ name: scenario, private: true, version: '1.0.0', dependencies }),
  );
  // Lock mode (ADR-0586): the install replays the committed lock; live (nightly) resolves fresh.
  const lock = registryLock(scenario);
  if (lock !== undefined) await writeOwnerFile(page, '/scratch/package-lock.json', lock);
  const install = await execLine(page, 'npm install');
  expect(install.exit, install.out).toBe(0);
  for (const [path, text] of Object.entries(files)) {
    await writeOwnerFile(page, `/scratch/${path}`, text);
  }
}

test('rollup 2 bundles from the terminal', async ({ page }) => {
  test.setTimeout(240_000);
  await installed(
    page,
    'bu-rollup-2',
    { rollup: '2.80.0' },
    {
      'lib.js': 'export const used = (x) => x * 2;\nexport const unused = 1;\n',
      'main.js': "import { used } from './lib.js';\nconsole.log(used(21));\n",
    },
  );
  expect(await execLine(page, 'npx rollup main.js --format cjs --silent')).toEqual({
    exit: 0,
    out: "'use strict';\n\nconst used = (x) => x * 2;\n\nconsole.log(used(21));\n",
  });
});

test('Vite 4 builds an app with its own rollup 3', async ({ page }) => {
  test.setTimeout(240_000);
  await installed(
    page,
    'bu-vite-4',
    { vite: '4.5.14' },
    {
      'index.html': '<div id="app"></div>\n<script type="module" src="/main.js"></script>\n',
      'main.js':
        "import './app.css';\nimport { used } from './lib.js';\ndocument.querySelector('#app').textContent = used(21);\n",
      'lib.js': 'export const used = (x) => `answer ${x * 2}`;\nexport const unused = "dropped";\n',
      'app.css': '#app { color: red; }\n',
    },
  );
  const build = await execLine(page, 'npx vite build');
  expect(build.exit, build.out).toBe(0);
  expect(build.out).toContain('5 modules transformed');
  // The asset names carry the content hashes.
  expect((await execLine(page, 'cat dist/index.html')).out).toBe(
    [
      '<script type="module" crossorigin src="/assets/index-0c2211d5.js"></script>',
      '<link rel="stylesheet" href="/assets/index-7181b86b.css">',
      '<div id="app"></div>\n\n',
    ].join('\n'),
  );
  expect((await execLine(page, 'cat dist/assets/index-0c2211d5.js')).out).toContain(
    'const c=s=>`answer ${s*2}`;document.querySelector("#app").textContent=c(21);',
  );
});
