import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import { npmRecordings } from './fixtures/npm-express/scenario.ts';

// Typeahead in the Workbench with original npm: a line typed while `npm install express` runs is
// the next prompt's input. bash 5 + npm 11.21.3 under a Linux PTY (npmjs.org; 2/2): echoed amid the
// install output, then the next prompt runs it, printing `TYPED`
// (rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt `npm-install`). An SDK host has no
// prompt of its own: it plays the prompt with `run.unread` and `typedAhead`, as the playground does.
test('a line typed during npm install runs at the next prompt (original npm)', async ({ page }) => {
  test.setTimeout(300_000);
  const responses = npmRecordings();
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await page.context().route('**/npm-registry/**', (route) => {
    const req = route.request();
    const { pathname, search } = new URL(req.url());
    const body = responses.get(
      `${req.method()} ${pathname.slice('/npm-registry'.length)}${search}`,
    );
    return body ? route.fulfill({ body }) : route.fulfill({ status: 404 });
  });
  await bootOwner(page, {
    workspaceId: 'typeahead',
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  try {
    await writeOwnerFile(page, '/scratch/package.json', '{"name":"app","version":"1.0.0"}\n');
    await writeOwnerFile(
      page,
      '/scratch/.npmrc',
      'update-notifier=false\nprogress=false\ncolor=false\n',
    );
    const result = await page.evaluate(async (url) => {
      const f = await import(/* @vite-ignore */ url);
      const terminal = f.currentProject().terminals.open();
      let out = '';
      terminal.attach((chunk: string) => {
        out += chunk;
      });
      const until = async (seen: () => boolean) => {
        while (!seen()) await new Promise((resolve) => setTimeout(resolve, 10));
      };
      // `--loglevel=http`: a line per fetch, so the key is typed while the install runs.
      const install = terminal.run('npm install express --loglevel=http', { stdinIsTTY: true });
      await until(() => out.includes('http fetch'));
      await terminal.write('echo TYPED\r');
      const exit = await install.exited;
      const unread = new TextDecoder().decode(await install.unread);
      await install.close();
      // The host's prompt: the first handed line runs; the rest is that run's input typed ahead.
      const end = unread.search(/[\r\n]/u);
      const mark = out.length;
      const next = terminal.run(unread.slice(0, end), {
        stdinIsTTY: true,
        typedAhead: new TextEncoder().encode(unread.slice(end + 1)),
      });
      await next.exited;
      await next.close();
      return { exit, unread, install: out.slice(0, mark), next: out.slice(mark) };
    }, sealedWorkbenchFixtureUrl);
    expect(result.exit, result.install).toEqual({ code: 0, signal: null });
    // Echoed by the run's terminal while npm installed, before its summary.
    expect(result.install).toMatch(/\necho TYPED\r\n[\s\S]*\nadded \d+ packages/u);
    expect(result.unread).toBe('echo TYPED\n');
    expect(result.next).toBe('TYPED\n');
  } finally {
    await closeOwner(page);
  }
});
