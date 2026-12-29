/** A page in the preview has no service workers (ADR-0690): what it reads, and what its tools do then. */
import { readFileSync, readdirSync } from 'node:fs';
import { type Frame, type Page, expect } from '@playwright/test';
import { openFrame } from '../browser-unit/fixtures/page-address.ts';

const dir = new URL('./preview-page-sw/', import.meta.url);
/** The files of `path` there, by their names in a project. */
function filesOf(path: string): Record<string, string> {
  const from = new URL(path, dir);
  return Object.fromEntries(
    readdirSync(from, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = `${entry.parentPath}/${entry.name}`.replaceAll('//', '/');
        return [`/${file.slice(from.pathname.length)}`, readFileSync(file, 'utf8')];
      }),
  );
}
export const pageServer = readFileSync(new URL('server.mjs', dir), 'utf8');
export const appFiles = filesOf('app/');

const NONE = 'false undefined';
const THERE = 'true object';
const look = (target: Frame | Page) =>
  target.evaluate(
    () => `${'serviceWorker' in navigator} ${typeof Reflect.get(navigator, 'serviceWorker')}`,
  );
const title = (target: Frame | Page) => target.evaluate(() => document.title);
const registrations = (page: Page) =>
  page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => new URL(scope).pathname),
  );

/** Every window a page can open or make, as its first script finds it. */
export async function proveAbsent(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, `${url}start`, 'program');
  const seen = await frame.evaluate(async () => {
    const look = (win: Window) =>
      `${'serviceWorker' in win.navigator} ${typeof Reflect.get(win.navigator, 'serviceWorker')}`;
    const add = async (attributes: Record<string, string>) => {
      const child = Object.assign(document.createElement('iframe'), attributes);
      const loaded = new Promise((resolve) => child.addEventListener('load', resolve));
      document.body.append(child);
      await loaded;
      return child.contentWindow as Window;
    };
    const start = (win: Window) => Reflect.get(win, 'atStart');
    const nested = await add({ src: '/nested' });
    // A blank frame, and the page that comes into it.
    const reused = document.createElement('iframe');
    document.body.append(reused);
    const reusedBlank = look(reused.contentWindow as Window);
    const came = new Promise((resolve) => reused.addEventListener('load', resolve));
    (reused.contentWindow as Window).location.href = '/reused';
    await came;
    const text = "<script>atStart = String('serviceWorker' in navigator)</script>";
    const srcdoc = await add({ srcdoc: text });
    const served = (win: Window) =>
      win.fetch('/api/x').then(async (r) => (await r.text()).slice(0, 40));
    return {
      start: start(window),
      nested: start(nested),
      reused: [reusedBlank, start(reused.contentWindow as Window)],
      // Its own scripts run before anything of ours, and nobody may look before: a window whose container
      // was read while blank has no `controller` ever. Compat.
      srcdoc: [start(srcdoc), look(srcdoc)],
      served: await Promise.all(
        [window, nested, reused.contentWindow as Window, srcdoc].map(served),
      ),
    };
  });
  expect(seen).toEqual({
    start: NONE,
    nested: NONE,
    reused: [NONE, NONE],
    srcdoc: ['true', NONE],
    served: Array(4).fill('program /api/x'),
  });

  const openBy = async (opener: Frame | Page, address: string) => {
    const opening = page.context().waitForEvent('page');
    await opener.evaluate((address) => void window.open(address), address);
    return opening;
  };
  const shows = async (opened: Page, address: string) => {
    await expect.poll(() => title(opened).catch(() => '')).toBe(address);
    expect(await opened.evaluate(() => Reflect.get(window, 'atStart')), address).toBe(NONE);
  };
  const blank = await openBy(frame, '');
  expect(await look(blank), 'a blank window').toBe(NONE);
  await blank.close();
  // Chromium keeps some blank windows for the page that comes, without the property our script took off there.
  // It works in such a page all the same, or what the page opens is the host's: a frame for uploads, and a window
  // whose opener has gone by then.
  const kept = await frame.evaluate(async () => {
    const add = async (doc: Document, attributes: Record<string, string>) => {
      const child = Object.assign(doc.createElement('iframe'), attributes);
      const loaded = new Promise((resolve) => child.addEventListener('load', resolve));
      doc.body.append(child);
      await loaded;
      return child;
    };
    const uploads = await add(document, { src: 'javascript:void(0)' });
    const came = new Promise((resolve) => uploads.addEventListener('load', resolve));
    uploads.src = '/kept';
    await came;
    const text = await add(uploads.contentDocument as Document, { srcdoc: '<p>text' });
    const answer = await (text.contentWindow as Window).fetch('/api/kept');
    return [
      Reflect.get(uploads.contentWindow as Window, 'atStart'),
      (await answer.text()).slice(0, 40),
    ];
  });
  expect(kept).toEqual([NONE, 'program /api/kept']);
  // Playwright tells of the window once its page is answered.
  const opening = page.context().waitForEvent('page');
  await frame.evaluate(async () => {
    window.open('/held', 'held');
    window.open('', 'held');
    await fetch('/arrived');
  });
  await frame.goto(new URL('/left', page.url()).href);
  await frame.evaluate(() => fetch('/release'));
  const first = await opening;
  await shows(first, '/held');
  const second = await openBy(first, '/second');
  await shows(second, '/second');
  await second.close();
  await first.close();

  const tab = await page.context().newPage();
  await tab.goto(new URL(`${url}tab`, page.url()).href);
  expect(await tab.evaluate(() => Reflect.get(window, 'atStart')), 'a tab of its own').toBe(NONE);
  await tab.close();

  // No script of ours runs there: compat.
  expect(await look(await openFrame(page, `${url}blocked`, 'program')), 'a CSP').toBe(THERE);
  expect(await look(page), 'the host').toBe(THERE);
}

/** What a page does by habit takes nothing from the preview, and nobody tells it of a success. */
export async function proveHarmless(page: Page, url: string): Promise<void> {
  const before = await registrations(page);
  for (const path of ['unregister', 'register']) {
    const frame = await openFrame(page, `${url}${path}`, 'program');
    await expect(frame.locator('pre'), path).toHaveText('no service workers');
    const next = await openFrame(page, `${url}next`, 'program');
    expect(await title(next), `the preview after ${path}`).toBe('/next');
    expect(await registrations(page), path).toEqual(before);
  }
}

/** The page of MSW's documentation: it renders once the mocks are on. */
export async function proveMocks(page: Page, url: string): Promise<void> {
  for (const version of ['msw', 'msw-3']) {
    const frame = await openFrame(page, `${url}?${version}`, 'program');
    await expect(frame.locator('p'), version).toHaveText(
      [
        `own: Ann of ${version}`,
        `other: Ann of ${version}`,
        `own, XHR: Ann of ${version}`,
        `other, XHR: Ann of ${version}`,
        'not mocked: Bob of the server',
      ],
      { timeout: 60_000 },
    );
  }
}

/** A page of `vite-plugin-pwa` works, and does not say it works without a network. */
export async function proveNoFalsePwa(page: Page, url: string): Promise<void> {
  const frame = await openFrame(page, url, 'program');
  await expect(frame.locator('h1')).toHaveText('notes');
  await expect(frame.locator('pre')).toContainText('five seconds later', { timeout: 15_000 });
  expect(await frame.locator('pre').textContent()).toBe('five seconds later\n');
}
