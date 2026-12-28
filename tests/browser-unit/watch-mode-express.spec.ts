import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';
import { watchedEdits, watchedExpress } from './fixtures/watch-mode/express-project.ts';

test('npm run dev with node --watch: a server that failed starts after an edit, the preview follows each save, Ctrl+C frees the port', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-watch-mode-express',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const get = (path: string) =>
    page.evaluate(async (path) => {
      try {
        const signal = AbortSignal.timeout(5000);
        return await (await fetch(`/preview/3112${path}`, { cache: 'no-store', signal })).text();
      } catch (error) {
        return String(error);
      }
    }, path);
  try {
    for (const [path, text] of Object.entries(watchedExpress()))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);

    const [[file, text]] = watchedEdits;
    const dev = execLineKeys(page, 'npm run dev', [
      { after: 'Failed running', file: `/scratch/${file}`, text },
      { after: 'last request', key: '\x03' },
    ]);
    for (const [at, [path, text, answer]] of watchedEdits.entries()) {
      if (at > 0) await writeOwnerFile(page, `/scratch/${path}`, text);
      await expect.poll(() => get('/'), { timeout: 30_000 }).toBe(answer);
    }
    expect(await get('/last')).toBe('"bye"');
    const { out } = await dev;
    expect(out).toContain("does not provide an export named 'greet'");
    expect(out.split('Restarting').length - 1, out).toBe(watchedEdits.length);
    expect(out).not.toContain('EADDRINUSE');

    const probe = `node -e "require('http').get('http://localhost:3112/').on('error',e=>console.log(e.code))"`;
    expect((await execLine(page, probe)).out.trim()).toBe('ECONNREFUSED');
    expect((await execLine(page, 'pgrep -af "index.js"')).exit).toBe(1);
  } finally {
    await closeOwner(page);
  }
});
