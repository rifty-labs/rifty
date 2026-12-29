/**
 * `next/image` under `next start`: the picture resized and encoded by `sharp`. `EXPECTED` is the
 * output of Node 24.16.0 on the same files and lock installed with `--cpu=wasm32`, the `sharp`
 * rifty gets; the native one differs only in PNG bytes (19575 and 32772). The last word is `x-nextjs-cache`:
 * the second answer is the copy Next keeps on disk.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

const EXPECTED = `\
/_next/image?url=%2Fp.png&w=256&q=75 200 image/png png 256x256 19579 MISS
/_next/image?url=%2Fp.png&w=256&q=75 200 image/webp webp 256x256 3664 MISS
/_next/image?url=%2Fp.png&w=640&q=75 200 image/png png 400x400 32687 MISS
/_next/image?url=%2Fp.png&w=640&q=75 200 image/webp webp 400x400 3594 MISS
/_next/image?url=%2Fp.png&w=256&q=75 200 image/png png 256x256 19579 HIT
/_next/image?url=%2Fp.png&w=256&q=75 200 image/webp webp 256x256 3664 HIT
/_next/image?url=%2Fp.png&w=640&q=75 200 image/png png 400x400 32687 HIT
/_next/image?url=%2Fp.png&w=640&q=75 200 image/webp webp 400x400 3594 HIT
/p.png 200 293706
`;

/**
 * Next takes `@next/swc-wasm-nodejs` from a download of its own, past `npm install`, at the address
 * `npm config get registry` prints; the lane's route has that tarball, as the lock names it.
 */
const BUILD = 'npx next build --webpack';

const file = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

test('next/image answers with the picture resized and compressed, as in Node', async ({ page }) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-next-image',
    // Stored: Next keeps the made picture only where the disk tells its free space.
    persistence: 'required',
    registryOrigin: 'https://registry.npmjs.org',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'next-image',
      templateId: 'browser-unit:next-image',
      files: {
        '/package.json': file('../registry-locks/bu-next-image/package.json'),
        ...registryLockFile('/package-lock.json', 'bu-next-image'),
        '/app/layout.js': file('./fixtures/next-image/app/layout.js'),
        '/app/page.js': file('./fixtures/next-image/app/page.js'),
        '/image.cjs': file('./fixtures/next-image/image.cjs'),
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/image.cjs',
    },
  });
  try {
    for (const line of ['npm install', 'node image.cjs make', BUILD]) {
      const run = await execLine(page, line);
      expect(run.exit, `${line}\n${run.out}`).toBe(0);
    }
    const run = await execLine(page, 'node image.cjs');
    expect({ exit: run.exit, out: run.out }).toEqual({ exit: 0, out: EXPECTED });
  } finally {
    await closeOwner(page);
  }
});
