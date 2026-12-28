/**
 * Next drops the rejections of a prerender it aborted: its `unhandledRejection` listener asks
 * `AsyncLocalStorage` whose they are. In Node 24.16.0 `next build` prints none; with
 * `NEXT_UNHANDLED_REJECTION_FILTER=disabled` this page's, twice.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

/** The wasm compiler by its variable: `next-image.spec.ts`. */
const BUILD = 'NEXT_TEST_WASM_DIR=node_modules/@next/swc-wasm-nodejs npx next build --webpack';

const file = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

test('next build tells no rejection of a prerender it aborted', async ({ page }) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-next-aborted-prerender',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'next-aborted-prerender',
      templateId: 'browser-unit:next-aborted-prerender',
      files: {
        '/package.json': file('../registry-locks/bu-next-image/package.json'),
        ...registryLockFile('/package-lock.json', 'bu-next-image'),
        '/next.config.js': 'module.exports = { cacheComponents: true };\n',
        '/app/layout.js': file('./fixtures/next-image/app/layout.js'),
        '/app/page.js': `import { Suspense } from 'react';
import { headers } from 'next/headers';

// Nobody waits for it: the abort of the prerender rejects it.
async function visit() {
  console.log('visit', (await headers()).get('user-agent'));
}
async function Agent() {
  visit();
  return <p>{(await headers()).get('user-agent')}</p>;
}
export default function Page() {
  return <Suspense fallback={<p>wait</p>}><Agent /></Suspense>;
}
`,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/next.config.js',
    },
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const build = await execLine(page, BUILD);
    expect(build.exit, build.out).toBe(0);
    expect(build.out).toContain('Generating static pages');
    expect(build.out).not.toContain('HANGING_PROMISE_REJECTION');
    expect(build.out).not.toContain('During prerendering');
  } finally {
    await closeOwner(page);
  }
});
