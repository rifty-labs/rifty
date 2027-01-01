/** A program's page sees the address it has on localhost, not `/preview/<port>/…` (ADR-0690). */
import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import {
  FORM_LISTENERS,
  NEXT,
  REACT_ROUTER,
  openFrame,
  pageAddressFiles,
  proveBlankClaimsNothing,
  proveBlockedScript,
  proveEvidenceIsSpent,
  proveFirstRequest,
  proveForgeryFails,
  proveForms,
  proveFormsAsCollected,
  proveFramesAndWorkers,
  proveFramesAtOnce,
  proveFramework,
  proveHostKeepsItsOwn,
  proveLateAddresses,
  proveLinkMenu,
  proveLoadingFrames,
  proveLocalhostAddresses,
  proveNavigations,
  proveNoReferrer,
  provePageStart,
  provePopups,
  proveRedirects,
  proveRestartedWorkerWaits,
  proveReturn,
  proveRouters,
  proveSavedFileClaimsNothing,
  proveSentOnWindows,
} from './fixtures/page-address.ts';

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

test('every way to a page of a node:http program, beside the host’s own', async ({ page }) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-page-address',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'page-address',
      templateId: 'browser-unit:page-address',
      files: {
        '/package.json': '{"private":true}',
        '/server.mjs': pageAddressFiles('')['/server.mjs'] as string,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/server.mjs',
    },
  });
  try {
    const url = await serve(page, 'node server.mjs 5173', 5173);
    const otherUrl = await serve(page, 'node server.mjs 3000', 3000);
    await test.step('SW restart', () => proveRestartedWorkerWaits(page, url, otherUrl));
    await test.step('start', () => provePageStart(page, url));
    await test.step('navigations', () => proveNavigations(page, url));
    await test.step('frames, workers', () => proveFramesAndWorkers(page, url, otherUrl));
    await test.step('frames at once', () => proveFramesAtOnce(page, url));
    await test.step('saved file', () => proveSavedFileClaimsNothing(page, url));
    await test.step('late addresses', () => proveLateAddresses(page, url));
    await test.step('evidence is spent', () => proveEvidenceIsSpent(page, url));
    await test.step('windows sent on', () => proveSentOnWindows(page, url));
    await test.step('redirects', () => proveRedirects(page, url, otherUrl));
    await test.step('localhost', () => proveLocalhostAddresses(page, url));
    await test.step('forms as collected', () => proveFormsAsCollected(page, url, FORM_LISTENERS));
    await test.step('popups', () => provePopups(page, url));
    await test.step('host', () => proveHostKeepsItsOwn(page, url));
    await test.step('no referrer', () => proveNoReferrer(page, url));
    await test.step('loading frames', () => proveLoadingFrames(page, url));
    await test.step('link menu', () => proveLinkMenu(page, url));
    await test.step('return', () => proveReturn(page, url));
    await test.step('blank', () => proveBlankClaimsNothing(page, url, otherUrl));
    await test.step('first request', () => proveFirstRequest(page, url, otherUrl));
    await test.step('forgery', () => proveForgeryFails(page, url, otherUrl));
    await test.step('CSP', () => proveBlockedScript(page, url));
  } finally {
    await closeOwner(page);
  }
});

/** The scenario's packages, installed from its lock, beside `files`. */
async function openProject(
  page: Page,
  lock: string,
  files: Record<string, string>,
  entryPath: string,
): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: lock,
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: lock,
      templateId: `browser-unit:${lock}`,
      files: {
        '/package.json': readFileSync(
          new URL(`../registry-locks/${lock}/package.json`, import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', lock),
        ...files,
      },
      firstMaterialization: { kind: 'install' },
      entryPath,
    },
  });
  await run(page, 'npm install');
}

async function run(page: Page, line: string): Promise<void> {
  const result = await execLine(page, line);
  expect(result.exit, `${line}\n${result.out}`).toBe(0);
}

test('React Router, Vue Router and TanStack Router match it under Vite, and Vite reloads a nested page', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await openProject(page, 'bu-page-address', pageAddressFiles('spa/'), '/main.js');
  try {
    const url = await serve(page, 'npx vite', 5173);
    await proveRouters(page, url, (path, text) => writeOwnerFile(page, `/scratch${path}`, text));
  } finally {
    await closeOwner(page);
  }
});

test('a React Router framework app hydrates at it, in dev and built', async ({ page }) => {
  test.setTimeout(240_000);
  await openProject(page, 'bu-page-address', pageAddressFiles('framework/'), '/vite.config.js');
  try {
    const dev = await serve(page, 'npm run dev', 5173);
    await proveFramework(page, dev, REACT_ROUTER);
    await proveForms(page, `${dev}word`, ['submit', 'click']);
    await run(page, 'npm run build');
    const built = await serve(page, 'npm start', 3000);
    await proveFramework(page, built, REACT_ROUTER);
    await proveForms(page, `${built}word`, ['submit', 'click']);
  } finally {
    await closeOwner(page);
  }
});

test('usePathname() of Next has no prefix', async ({ page }) => {
  test.setTimeout(240_000);
  await openProject(page, 'bu-next-image', pageAddressFiles('next/'), '/app/page.js');
  try {
    // `next-image.spec.ts` says why the variable.
    await run(
      page,
      'NEXT_TEST_WASM_DIR=node_modules/@next/swc-wasm-nodejs npx next build --webpack',
    );
    const url = await serve(page, 'npx next start', 3000);
    await proveFramework(page, url, NEXT);
    // `Location: http://localhost:3000/about`, as Next sends it.
    await openFrame(page, `${url}go`, 'program');
    await expect(page.frameLocator('[name=program]').locator('h1')).toHaveText(NEXT.about);
    // The click is a guard: `fetch` had no `Origin`, which Next lets pass; the form as sent was refused.
    await proveForms(page, `${url}action`, ['click', 'submit']);
  } finally {
    await closeOwner(page);
  }
});

test('a SvelteKit form is taken from its own page', async ({ page }) => {
  test.setTimeout(240_000);
  await openProject(page, 'bu-sveltekit', pageAddressFiles('sveltekit/'), '/vite.config.js');
  try {
    await run(page, 'npm run build');
    await proveForms(page, await serve(page, 'npm run preview', 4173), ['submit', 'click']);
  } finally {
    await closeOwner(page);
  }
});
