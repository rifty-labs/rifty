import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import { LINES, monorepo, opened } from './fixtures/npm-workspaces-vite.ts';

// no-COI twin: tests/no-coi/npm-workspaces-vite.spec.ts.
test('a monorepo installs from its lock, builds, and its app opens', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'bu-npm-workspaces-vite',
    template: 'hidden-empty',
    publicProjectRoot: '/scratch',
    registryOrigin: new URL(registryUpstream({})).origin,
    persistence: 'ephemeral',
    npmImageUrl: '/npm.bin',
    npmImageMode: 'fallback',
  });
  try {
    for (const [path, text] of Object.entries(monorepo('bu-vite-7.3.6-dev')))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    for (const line of LINES) {
      const { exit, out } = await execLine(page, line);
      expect(exit, `${line}\n${out}`).toBe(0);
    }
    const server = await page.evaluateHandle(async (fixtureUrl) => {
      const f = await import(/* @vite-ignore */ fixtureUrl);
      const terminal = f.currentProject().terminals.open();
      let log = '';
      terminal.attach((chunk: string) => {
        log += chunk;
      });
      const ready = new Promise<string>((resolve) =>
        f.currentSessionTools().previews.subscribe((entries: { port: number; url: string }[]) => {
          const live = entries.find((entry) => entry.port === 5174);
          if (live) resolve(live.url);
        }),
      );
      const run = terminal.run('npm run dev -w apps/web');
      const ended = run.exited.then(() => {
        throw Error(log);
      });
      const frame = document.createElement('iframe');
      frame.src = await Promise.race([ready, ended]);
      document.body.append(frame);
      return run;
    }, sealedWorkbenchFixtureUrl);
    try {
      await expect(page.frameLocator('iframe').locator('#app')).toHaveText('built 42', {
        timeout: 30_000,
      });
    } finally {
      await server.evaluate(async (run) => {
        await run.stop();
        await run.close();
      });
    }
  } finally {
    await closeOwner(page);
  }
});

test('a saved monorepo opens with its packages, and its members build', async ({ page }) => {
  test.setTimeout(180_000);
  const files = Object.entries(opened(monorepo('bu-vite-7.3.6-dev')));
  const options = {
    workspaceId: `npm-workspaces-${randomUUID()}`,
    persistence: 'required',
    plan: {
      kind: 'vite',
      id: 'scratch',
      starterId: 'npm-workspaces',
      templateId: 'browser-unit:npm-workspaces',
      files: Object.fromEntries(files.map(([path, text]) => [`/${path}`, text])),
      firstMaterialization: { kind: 'install' },
      port: 5174,
    },
  } as const;
  await gotoHarness(page);
  await bootOwner(page, options);
  try {
    // An edit: an untouched scratch project opens anew from its starter (ADR-0414).
    const edit = 'echo "// mine" >> packages/core/src.js && test ! -e node_modules/vite';
    expect(await execLine(page, edit)).toEqual({ exit: 0, out: '' });
  } finally {
    await closeOwner(page);
  }
  await gotoHarness(page);
  await bootOwner(page, options);
  try {
    // Nobody has typed an install.
    const line = 'cd packages/core && npm run build && cd ../../apps/web && npm run build';
    const built = await execLine(page, line);
    expect(built.exit, built.out).toBe(0);
    expect(built.out).toContain('built in');
  } finally {
    await closeOwner(page);
  }
});
