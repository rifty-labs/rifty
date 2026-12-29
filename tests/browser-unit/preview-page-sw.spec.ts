/** A page in the preview has no service workers of its own, and says so (ADR-0690). */
import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import {
  appFiles,
  pageServer,
  proveAbsent,
  proveHarmless,
  proveMocks,
  proveNoFalsePwa,
} from '../fixtures/preview-page-sw.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

const LOCK = 'bu-preview-page-sw';

/** Runs `line` in a terminal until the test ends; its preview URL once `port` listens. */
function serve(page: Page, line: string, port: number): Promise<string> {
  return page.evaluate(
    async ({ fixtureUrl, line, port }) => {
      const fixture = await import(/* @vite-ignore */ fixtureUrl);
      const terminal = fixture.currentProject().terminals.open();
      let log = '';
      terminal.attach((chunk: string) => {
        log += chunk;
      });
      const ready = new Promise<string>((resolve) =>
        fixture
          .currentSessionTools()
          .previews.subscribe((entries: { port: number; url: string }[]) => {
            const live = entries.find((entry) => entry.port === port);
            if (live) resolve(live.url);
          }),
      );
      return Promise.race([
        ready,
        terminal.run(line).exited.then(() => {
          throw Error(log);
        }),
      ]);
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, line, port },
  );
}

async function run(page: Page, line: string): Promise<void> {
  const result = await execLine(page, line);
  expect(result.exit, `${line}\n${result.out}`).toBe(0);
}

async function openProject(page: Page, files: Record<string, string>, entryPath: string) {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: LOCK,
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: LOCK,
      templateId: `browser-unit:${LOCK}`,
      files,
      firstMaterialization: { kind: 'install' },
      entryPath,
    },
  });
}

test('no window of a program has it, and what its pages do by habit harms no preview', async ({
  page,
}) => {
  await openProject(
    page,
    { '/package.json': '{"private":true}', '/server.mjs': pageServer },
    '/server.mjs',
  );
  try {
    const url = await serve(page, 'node server.mjs 5173', 5173);
    await test.step('absent', () => proveAbsent(page, url));
    await test.step('harmless', () => proveHarmless(page, url));
  } finally {
    await closeOwner(page);
  }
});

test('MSW mocks a Vite and React page as its documentation says; a PWA promises no offline', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const packages = new URL(`../registry-locks/${LOCK}/package.json`, import.meta.url);
  await openProject(
    page,
    {
      '/package.json': readFileSync(packages, 'utf8'),
      ...registryLockFile('/package-lock.json', LOCK),
      ...appFiles,
    },
    '/src/main.jsx',
  );
  try {
    await run(page, 'npm install');
    await run(page, 'npx msw init public --no-save');
    await test.step('MSW', async () => proveMocks(page, await serve(page, 'npx vite', 5173)));
    await run(page, 'npx vite build pwa');
    await test.step('PWA', async () =>
      proveNoFalsePwa(page, await serve(page, 'npx vite preview pwa', 4173)));
  } finally {
    await closeOwner(page);
  }
});
