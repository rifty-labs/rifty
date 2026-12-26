/**
 * `npx <package>` of a package npm published under a scope, in a Workbench without npm's own image.
 * Expected: live Node v24.16.0 with npm 11.21.3 over the same lock.
 */
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

const SHA = `node -p "require('crypto').createHash('sha256').update(require('fs').readFileSync('out.css')).digest('hex')"`;

test('npx starts the installed Tailwind and Eleventy by their package names', async ({ page }) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-npx-packages',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'npx-packages',
      templateId: 'browser-unit:npx-packages',
      files: {
        '/package.json': readFileSync(
          new URL('../registry-locks/bu-npx-packages/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'bu-npx-packages'),
        '/in.css': '@import "tailwindcss" source("./site");\n',
        '/site/index.liquid':
          '---\ntitle: Boxes\n---\n<h1 class="font-bold underline">{{ title }}</h1>\n',
        '/site/about.md': '# Hello {{ 40 | plus: 2 }}\n',
        '/run.mjs': '',
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/run.mjs',
    },
  });
  try {
    const run = async (line: string) => {
      const { exit, out } = await execLine(page, line);
      expect(exit, `${line}\n${out}`).toBe(0);
      return stripVTControlCharacters(out);
    };
    await run('npm install');
    expect(await run('npx @tailwindcss/cli -i in.css -o out.css')).toContain('Done in');
    expect((await run(SHA)).trim()).toBe(
      '19db1bb02b42f1bdc53eff717be1a5b219133fd4af405f34cd7e979891c7925f',
    );
    expect(await run('npx @11ty/eleventy --input=site --output=_site')).toContain('Wrote 2 files');
    expect(await run('cat _site/index.html _site/about/index.html')).toBe(
      '<h1 class="font-bold underline">Boxes</h1>\n<h1>Hello 42</h1>\n',
    );
  } finally {
    await closeOwner(page);
  }
});
