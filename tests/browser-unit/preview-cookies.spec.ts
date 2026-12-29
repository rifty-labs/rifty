/** Logins of a program in the preview hold, as on localhost: one store of cookies per project. */
import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import {
  COOKIE_SERVER,
  PLAIN_SERVER,
  proveAuthJs,
  proveLogins,
  proveNextLogin,
  provePlain,
  proveRequests,
  proveSecondTab,
  proveSocketIo,
  visitPlain,
} from './fixtures/preview-cookies.ts';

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

const plainProject = (id: string): Parameters<typeof bootOwner>[1] => ({
  workspaceId: `bu-cookies-${id}`,
  persistence: 'ephemeral',
  plan: {
    kind: 'node-cli',
    id: 'scratch',
    starterId: 'cookies',
    templateId: 'browser-unit:cookies',
    files: { '/package.json': '{"private":true}', '/server.mjs': PLAIN_SERVER },
    firstMaterialization: { kind: 'install' },
    entryPath: '/server.mjs',
  },
});

async function run(page: Page, line: string): Promise<void> {
  const result = await execLine(page, line);
  expect(result.exit, `${line}\n${result.out}`).toBe(0);
}

test('express-session, passport, a login by redirects, Auth.js, socket.io', async ({ page }) => {
  test.setTimeout(240_000);
  await openProject(page, 'bu-preview-logins', { '/server.mjs': COOKIE_SERVER }, '/server.mjs');
  try {
    const url = await serve(page, 'node server.mjs 5173 3000', 5173);
    const otherUrl = await serve(page, 'node server.mjs 3000', 3000);
    await test.step('requests', () => proveRequests(page, url, otherUrl));
    await test.step('logins', () => proveLogins(page, url));
    await test.step('socket.io', () => proveSocketIo(page, url));
    await test.step('Auth.js', () => proveAuthJs(page, url));
    await test.step('second tab', () => proveSecondTab(page, url));
  } finally {
    await closeOwner(page);
  }
});

test('as on localhost: redirects, credentials, sockets, another site', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, plainProject('plain'));
  try {
    const url = await serve(page, 'node server.mjs 5173 5174', 5173);
    await provePlain(page, url, url.replace('5173', '5174'));
  } finally {
    await closeOwner(page);
  }
});

/** A page of the Workbench has one project at a time: here they follow each other on one port. */
test('another project has cookies of its own', async ({ page }) => {
  const visit = async (id: string, cookie: string) => {
    await gotoHarness(page);
    await bootOwner(page, plainProject(id));
    try {
      return await visitPlain(page, await serve(page, 'node server.mjs 5173', 5173), cookie);
    } finally {
      await closeOwner(page);
    }
  };
  expect(await visit('one', 'of=one')).toEqual(['-', '-', 'of=one']);
  expect(await visit('other', 'of=other')).toEqual(['-', '-', 'of=other']);
});

test('cookies() of Next', async ({ page }) => {
  test.setTimeout(240_000);
  const read = (path: string) =>
    readFileSync(new URL(`./fixtures/preview-cookies/next${path}`, import.meta.url), 'utf8');
  const files = ['/app/layout.js', '/app/page.js', '/app/login/route.js'];
  await openProject(
    page,
    'bu-next-image',
    Object.fromEntries(files.map((path) => [path, read(path)])),
    '/app/page.js',
  );
  try {
    // `next-image.spec.ts` says why the variable.
    await run(
      page,
      'NEXT_TEST_WASM_DIR=node_modules/@next/swc-wasm-nodejs npx next build --webpack',
    );
    await proveNextLogin(page, await serve(page, 'npx next start', 3000));
  } finally {
    await closeOwner(page);
  }
});
