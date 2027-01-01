/** The playground's panel beside a program with several servers: it shows the page's, not an API's. */
import { type Page, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PAGE = 4300;
const API = 5300;
const SECOND = 6300;
// `/open/<kinds>` of any server opens more of them in one turn, `/break` breaks `page` or heals it. `slow`:
// a page that compiles, longer than the panel waits for one answer. `mute`: an API that does not answer.
// `nego`: a page only to who asks for one (Accept text/html), JSON to anyone else.
const MAIN = `const http = require('node:http');
const compiled = new Promise((resolve) => { globalThis.compile = () => setTimeout(resolve, 6000); });
const kinds = {
  page: [${PAGE}, 200, 'text/html'],
  slow: [${PAGE}, 200, 'text/html; charset=utf-8'],
  api: [${API}, 404, 'application/json'],
  mute: [${API}, 404, 'application/json'],
  second: [${SECOND}, 200, 'text/html'],
  nego: [${PAGE}, 200, 'text/html'],
};
let broken = false;
const open = (names) => {
  for (const name of names.split(',')) {
    const [port, status, type] = kinds[name];
    http.createServer(async (req, res) => {
      if (req.url.startsWith('/open/')) open(req.url.slice(6));
      else if (req.url === '/break') broken = !broken;
      else if (name === 'slow') { compile(); await compiled; }
      else if (name === 'mute') return void console.log('mute asked');
      const fails = broken && name === 'page';
      const json = name === 'api' || (name === 'nego' && !(req.headers.accept ?? '').includes('text/html'));
      res.writeHead(fails ? 500 : status, { 'content-type': json ? 'application/json' : type });
      res.end(json ? '{}' : '<h1>' + (fails ? 'broken' : name) + '</h1>');
      if (req.url === '/') console.log(name + ' answered');
    }).listen(port);
  }
};
open(process.argv[2]);`;

/** Runs the program and shows the real panel over the project's own list of previews. */
async function start(page: Page, first: string): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-panel-page',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  await writeOwnerFile(page, '/scratch/main.cjs', MAIN);
  await page.evaluate(
    async ({ url, first }) => {
      const fixture = await import(/* @vite-ignore */ url);
      const panel = await import('/src/browser-unit/preview-panel-selection-harness.tsx');
      const root = document.createElement('div');
      document.body.append(root);
      panel.mountPreviewPanelSelectionHarness(root);
      fixture.currentSessionTools().previews.subscribe(panel.publishPreviewPanelPorts);
      const log = document.body.appendChild(document.createElement('pre'));
      log.id = 'log';
      const terminal = fixture.currentProject().terminals.open();
      terminal.attach((chunk: string) => log.append(chunk));
      terminal.run(`node main.cjs ${first}`);
    },
    { url: sealedWorkbenchFixtureUrl, first },
  );
}
const open = (page: Page, port: number, names: string) =>
  page.evaluate(async (path) => void (await fetch(path)), `/preview/${port}/open/${names}`);
const shown = (page: Page) => page.locator('.rf-preview__switcher');
const heading = (page: Page) => page.frameLocator('.rf-preview__frame').locator('h1');
const log = (page: Page) => page.locator('#log');

test.describe('the preview panel of a program with several servers', () => {
  test.afterEach(({ page }) => closeOwner(page));

  test('stays on the page when an API opens later, and does not load it again', async ({
    page,
  }) => {
    await start(page, 'page');
    await expect(heading(page)).toHaveText('page');
    await page
      .locator('.rf-preview__frame')
      .evaluate((frame) => frame.setAttribute('data-was', ''));
    await open(page, PAGE, 'api');
    await expect(log(page)).toContainText('api answered');
    await expect(shown(page).locator('option')).toHaveCount(2);
    await expect(shown(page)).toHaveValue(String(PAGE));
    await expect(page.locator('.rf-preview__frame[data-was]')).toHaveCount(1);
  });

  test('stays on the page while an API that opens later has not answered', async ({ page }) => {
    await start(page, 'page');
    await expect(heading(page)).toHaveText('page');
    const shownOf = await page.evaluateHandle(() => {
      const switcher = document.querySelector<HTMLSelectElement>('.rf-preview__switcher');
      const seen = new Set<string | undefined>();
      const look = () => {
        seen.add(switcher?.value);
        requestAnimationFrame(look);
      };
      look();
      return seen;
    });
    await open(page, PAGE, 'mute');
    await expect(log(page)).toContainText('mute asked');
    await expect(shown(page).locator('option')).toHaveCount(2);
    expect(await shownOf.evaluate((seen) => [...seen])).toEqual([String(PAGE)]);
  });

  test('stays on a page that only a document is answered with when an API opens later', async ({
    page,
  }) => {
    await start(page, 'nego');
    // Boot to the first page: up to 2.9 s under CPUQuota=30%.
    await expect(heading(page)).toHaveText('nego', { timeout: 15_000 });
    await open(page, PAGE, 'api');
    await expect(log(page)).toContainText('api answered');
    await expect(shown(page).locator('option')).toHaveCount(2);
    await expect(shown(page)).toHaveValue(String(PAGE));
    await expect(heading(page)).toHaveText('nego');
  });

  test('goes from an API to the page that opens later', async ({ page }) => {
    await start(page, 'api');
    await expect(shown(page)).toHaveValue(String(API));
    await open(page, API, 'page');
    await expect(heading(page)).toHaveText('page');
    await expect(shown(page)).toHaveValue(String(PAGE));
  });

  test('shows the page when both open at once', async ({ page }) => {
    await start(page, 'page,api');
    await expect(heading(page)).toHaveText('page');
    await expect(shown(page)).toHaveValue(String(PAGE));
  });

  test('shows the API until a page that compiles for long answers', async ({ page }) => {
    await start(page, 'slow,api');
    await expect(log(page)).toContainText('api answered');
    await expect(shown(page)).toHaveValue(String(API));
    await expect(heading(page)).toHaveText('slow', { timeout: 20_000 });
    await expect(shown(page)).toHaveValue(String(PAGE));
  });

  test('keeps the port the user picked when a page opens and answers', async ({ page }) => {
    await start(page, 'page,api');
    await expect(heading(page)).toHaveText('page');
    await shown(page).selectOption(String(API));
    await open(page, PAGE, 'second');
    await expect(log(page)).toContainText('second answered');
    // Asked after the panel, so answered after it.
    await page.evaluate(async (url) => (await fetch(url)).text(), `/preview/${SECOND}/`);
    await expect(shown(page).locator('option')).toHaveCount(3);
    await expect(shown(page)).toHaveValue(String(API));
  });

  test('stays on a page that answers an error after Reload', async ({ page }) => {
    await start(page, 'page,api');
    await expect(heading(page)).toHaveText('page');
    const reload = page.getByRole('button', { name: 'Reload preview' });
    const asked = async () => ((await log(page).textContent()) ?? '').split('page answered').length;
    for (const text of ['broken', 'page']) {
      const before = await asked();
      await page.evaluate(async (url) => void (await fetch(url)), `/preview/${PAGE}/break`);
      await reload.click();
      await expect(heading(page)).toHaveText(text);
      await expect(shown(page)).toHaveValue(String(PAGE));
      // By the panel, then by its frame.
      await expect.poll(asked).toBe(before + 2);
    }
  });

  test('goes to a second page, as to any new server', async ({ page }) => {
    await start(page, 'page,api');
    await expect(heading(page)).toHaveText('page');
    await open(page, PAGE, 'second');
    await expect(heading(page)).toHaveText('second');
  });

  test('stays on the newer page when the older one answers after it', async ({ page }) => {
    await start(page, 'slow');
    await expect(shown(page)).toHaveValue(String(PAGE));
    await open(page, PAGE, 'second');
    await expect(heading(page)).toHaveText('second');
    await expect(log(page)).toContainText('slow answered', { timeout: 20_000 });
    await expect(shown(page).locator('option')).toHaveCount(2);
    await expect(shown(page)).toHaveValue(String(SECOND));
    await expect(heading(page)).toHaveText('second');
  });
});
