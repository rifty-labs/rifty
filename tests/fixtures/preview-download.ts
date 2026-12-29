import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { type Browser, type Download, type Frame, type Page, expect } from '@playwright/test';
import { openFrame } from '../browser-unit/fixtures/page-address.ts';

const dir = new URL('./preview-download/', import.meta.url);
const files = (...names: string[]): Readonly<Record<string, string>> =>
  Object.fromEntries(names.map((name) => [name, readFileSync(new URL(name, dir), 'utf8')]));

/** A page of links with `download` and its `node:http` server. */
export const downloadFiles = files('server.mjs', 'page.html');
/** The same in an application: Express, helmet, FileSaver. */
export const shopFiles = files('shop.mjs');

/** The connection's own, and what no request has in the preview: codings, `Origin`, `Referer`, `Sec-*`. */
const NOT_HERE = /^(host|connection|accept-encoding|origin|referer|sec-.*)$/;

type Look = { seen: string[]; frames: number; at: string };
type Row = { saved: string; seen?: string[]; frames?: number; at?: string };

/** What the browser saved: the name it offers and the bytes, or that it failed. */
export async function saved(download: Download): Promise<string> {
  const name = download.suggestedFilename();
  if ((await download.failure()) !== null) return `${name}: failed`;
  const bytes = readFileSync(await download.path());
  return `${name}: ${bytes.length > 200 ? `${bytes.length} bytes` : bytes}`;
}

/**
 * Every row of a program's page in a frame: of a real Node server, or of the preview. Another
 * origin is the real server at 127.0.0.1, in both.
 */
export async function downloadsOf(
  page: Page,
  open: (path: string) => Promise<Frame>,
  port: number,
  nodePort: number,
): Promise<{ rows: Record<string, Row>; asked: unknown }> {
  const own = `http://localhost:${port}`;
  const foreign = `http://127.0.0.1:${nodePort}`;
  let frame = await open('');
  let clicks = 0;
  const rows: Record<string, Row> = {};
  const next = () => page.waitForEvent('download', { timeout: 5_000 });
  const link = async (href: string, name: string, how?: string) => {
    // Chromium drops the eleventh such click of a second in one frame.
    if (++clicks > 9) {
      frame = await open('');
      await look();
      clicks = 1;
    }
    await frame.evaluate(`link(${JSON.stringify([href, name, how]).slice(1, -1)})`);
  };
  const look = () => frame.evaluate('look()') as Promise<Look>;
  const row = async (name: string, act: () => Promise<unknown>) => {
    const download = next().then(saved, () => 'nothing');
    await act();
    rows[name] = { saved: await download, ...(await look()) };
  };
  /** What saves nothing: the next download is the first to come. */
  const nothing = async (name: string, act: () => Promise<unknown>) => {
    const download = next();
    await act();
    const seen = await look();
    await link('/plain?after', 'after.txt', 'attached');
    rows[name] = { saved: `then ${await saved(await download)}`, ...seen };
    await look();
  };

  const remains = async (name: string, how: string, state: unknown[]) => {
    frame = await open('');
    clicks = 0;
    const download = how === 'attached' ? next() : undefined;
    await link('/plain?left', 'left.txt', how);
    await download;
    expect(await frame.evaluate('remains()'), name).toEqual(state);
  };
  await remains('after a download', 'attached', ['', null, false]);
  await remains('after a cancelled one', 'prevented by navigate', ['AbortError', null, true]);
  frame = await open('');

  await look();
  const named = ['attach', 'bare', 'inline', 'star', 'unnamed', 'quoted', 'typeless', 'raw'];
  for (const file of ['plain', ...named, 'html', 'untyped', 'empty'])
    for (const name of ['a.txt', 'report', ''])
      await row(`${file} as "${name}"`, () => link(`/${file}?q=1#hash`, name, 'attached'));
  for (const file of ['coded', 'sized', 'codedhtml', 'archive'])
    for (const name of ['a.txt', 'a.csv.gz', ''])
      await row(`${file} as "${name}"`, () => link(`/${file}`, name, 'attached'));
  // The last is a name cut in the middle of an emoji.
  for (const name of ['../b/c.txt', '..', 'a"b;%41 #1? ф.txt', "it's (1)*.txt", 'cut\ud83d.txt'])
    await row(`plain as "${name}"`, () => link('/plain', name, 'attached'));
  await row('a path like the prefix', () => link('/preview/5173x', '', 'attached'));
  await row('the root', () => link('/slow/..', '', 'attached'));
  for (const how of ['detached', 'dispatched'])
    await row(how, () => link(`/plain?${how}`, 'a.txt', how));
  for (const [how, options] of [
    ['by the user', {}],
    ['with ctrl', { modifiers: ['Control'] }],
    ['with shift', { modifiers: ['Shift'] }],
    ['by the middle button', { button: 'middle' }],
  ] as const)
    await row(how, async () => {
      await link('/plain?user', 'a.txt');
      await frame.locator('#link').click(options as object);
    });
  for (const failure of ['e204', 'e206', 'e304', 'e404', 'e500', 'gone', 'cut'])
    await row(failure, () => link(`/${failure}`, 'a.txt', 'attached'));
  for (const to of ['/plain?to', '/plain?to#own', '../plain?up', '/файл?to', `${own}/html?to#own`])
    for (const name of ['a.txt', 'redirect', ''])
      await row(`redirect to ${to.replace(own, 'own ')} as "${name}"`, () =>
        link(`/redirect?to=${encodeURIComponent(to)}`, name, 'attached'),
      );
  // The page is about to leave for the other origin there (`beforeunload`), and stays here: compat.
  await row('redirect to another origin', () =>
    link(`/redirect?to=${encodeURIComponent(`${foreign}/attach`)}`, 'a.txt', 'attached'),
  );
  rows['redirect to another origin']?.seen?.splice(1);
  await row('another origin', () => link(`${foreign}/attach`, 'a.txt', 'attached'));
  await row('data:', () => link('data:text/plain,of the page', 'a.txt', 'attached'));
  await row('blob:', () =>
    frame.evaluate(`link(URL.createObjectURL(new Blob(['of the page'])), 'a.txt', 'attached')`),
  );
  await row('moved by navigate', () => link('/plain', 'a.txt', 'moved by navigate'));
  await nothing('moved and prevented', () => link('/plain', 'a.txt', 'moved and prevented'));
  await nothing('prevented by click', () => link('/plain', 'a.txt', 'prevented by click'));
  await nothing('prevented by navigate', () => link('/plain', 'a.txt', 'prevented by navigate'));

  // Two at once: the second does not end the first.
  const two: Download[] = [];
  const both = new Promise<void>((resolve) => {
    const take = (download: Download) => {
      if (two.push(download) < 2) return;
      page.off('download', take);
      resolve();
    };
    page.on('download', take);
  });
  await link('/slow', 'one.txt', 'attached');
  await link('/plain', 'two.txt', 'attached');
  await both;
  rows['two at once'] = { saved: (await Promise.all(two.map(saved))).sort().join(', ') };

  // The page leaves while its file comes; the address opens as a page without `download`.
  await look();
  const slow = next();
  await link('/slow', 'left.txt', 'attached');
  const left = await slow;
  await frame.evaluate(() => {
    setTimeout(() => location.assign('/html'));
  });
  rows['the page left'] = { saved: await saved(left) };
  await frame.locator('text=body of html').waitFor();
  // Each once: Chromium asks again for a download that broke.
  const asks = (
    JSON.parse(await frame.evaluate(() => fetch('/asked').then((r) => r.text()))) as [
      request: string,
      headers: Record<string, string>,
    ][]
  )
    .filter(([request]) => request !== 'GET /attach')
    .map(([request, headers]) => [
      request.replace(/=http.*/, '=http…'),
      ...Object.keys(headers)
        .filter((name) => !NOT_HERE.test(name))
        .sort()
        .map((name) => `${name}: ${headers[name]}`),
    ]);
  const asked = [...new Set(asks.map((ask) => JSON.stringify(ask)))];

  // Saved as it comes, not first held: this one has no end.
  frame = await open('');
  const endless = next();
  await link('/endless', 'a.txt', 'attached');
  await (await endless).cancel();
  await frame.waitForFunction(() =>
    fetch('/asked').then(async (r) => (await r.text()).includes('endless closed')),
  );

  // Its program has a fake clock, and turns it by an hour while the server ponders: the file still
  // comes, and so does the next one.
  frame = await open('');
  clicks = 0;
  await frame.evaluate(() => {
    let now = 0;
    const timers: (() => void)[] = [];
    const turn = () => {
      now += 3_600_000;
      for (const run of timers) run();
    };
    Date.now = () => now;
    Object.assign(globalThis, { setTimeout: (run: () => void) => timers.push(run), turn });
  });
  const [held, meanwhile] = ['held.txt', 'meanwhile.txt'].map((name) =>
    page
      .waitForEvent('download', {
        predicate: (d) => d.suggestedFilename() === name,
        timeout: 9_000,
      })
      .then(saved, () => `no ${name}`),
  );
  await link('/held', 'held.txt', 'attached');
  await expect
    .poll(() => frame.evaluate(() => fetch('/asked').then((r) => r.text())))
    .toContain('GET /held');
  await frame.evaluate('turn()');
  await link('/plain', 'meanwhile.txt', 'attached');
  await meanwhile;
  await frame.evaluate(() => fetch('/release').then((r) => r.text()));
  rows['a fake clock turned'] = { saved: `${await held}, ${await meanwhile}` };

  // It frames nothing, and still saves.
  frame = await open('csp');
  await look();
  await row('frame-src none', () => link('/plain', 'a.txt', 'attached'));
  return { rows, asked };
}

/** A preview in a tab of its own (compat): the page is its own host, so it sees the frame and its CSP rules it. */
export async function ownTabSaves(page: Page, url: string): Promise<void> {
  const tab = await page.context().newPage();
  const click = async (path: string) => {
    await tab.goto(new URL(`${url}${path}`, page.url()).href);
    await tab.evaluate('look()');
    // Relative: with the prefix, that a tab keeps.
    await tab.evaluate(`link('plain', 'a.txt', 'attached')`);
  };
  const download = tab.waitForEvent('download');
  await click('');
  expect(await saved(await download)).toBe('a.txt: body of plain');
  let any = false;
  tab.on('download', () => {
    any = true;
  });
  await click('csp');
  await expect
    .poll(async () => ((await tab.evaluate('look()')) as Look).seen)
    .toContain('frame-src');
  expect(any).toBe(false);
  await tab.close();
}

/** A frame whose page is gone goes with the next download. */
export async function frameGoes(page: Page, open: (path: string) => Promise<Frame>): Promise<void> {
  await page.clock.install();
  const frames = page.locator('iframe[data-rifty-download]');
  const save = async (before?: () => Promise<void>) => {
    const frame = await open('');
    await before?.();
    const download = page.waitForEvent('download', { timeout: 5_000 });
    await frame.evaluate(`link('/plain', 'a.txt', 'attached')`);
    expect(await saved(await download)).toBe('a.txt: body of plain');
    return frame;
  };
  const frame = await save();
  await frame.evaluate(() => {
    setTimeout(() => location.assign('/html'));
  });
  await frame.locator('text=body of html').waitFor();
  await page.clock.fastForward(6 * 60_000);
  // The host may have its files elsewhere, and a style for its frames.
  await save(() =>
    page.evaluate(() => {
      document.head.append(document.createElement('base'), document.createElement('style'));
      (document.querySelector('base') as HTMLBaseElement).href = 'http://127.0.0.1:9/';
      (document.head.lastChild as HTMLStyleElement).textContent = 'iframe { display: block }';
    }),
  );
  expect(await frames.count()).toBe(1);
  expect(await frames.boundingBox()).toBeNull();
  await page.evaluate(() => {
    document.querySelector('base')?.remove();
    document.head.lastChild?.remove();
  });
}

/** The rows of a real Node server in the same browser; it serves until `use` ends. */
export async function withNode<T>(
  browser: Browser,
  use: (node: { rows: Promise<unknown>; port: number }) => Promise<T>,
): Promise<T> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await once(probe.close(), 'close');
  const server = spawn(process.execPath, ['server.mjs', String(port)], {
    cwd: fileURLToPath(dir),
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const context = await browser.newContext();
  try {
    await once(server.stdout, 'data');
    const page = await context.newPage();
    await page.goto(`http://localhost:${port}/asked`);
    const open = (path: string) => openFrame(page, `/${path}`, 'program');
    return await use({ rows: downloadsOf(page, open, port, port), port });
  } finally {
    await context.close();
    server.kill('SIGKILL');
  }
}

/** What the page saves from real Node 24 too (run by hand: CI installs no packages for Node). */
export async function shopSaves(page: Page, frame: Frame): Promise<void> {
  const csv = 'id,client,total\n"1","Zoë, ""the first""","120"\n"2","Фёдор","80"\n';
  for (const [button, file] of [
    ['report', `report ё.csv: ${csv}`],
    ['export', `export.csv: ${csv}`],
    ['saved', `my orders.csv: ${csv}`],
    ['blob', 'table.txt: 1\tZoë, "the first"\t120\n2\tФёдор\t80'],
  ] as const) {
    const download = page.waitForEvent('download', { timeout: 15_000 });
    await frame.locator(`#${button}`).click();
    expect(await saved(await download), button).toBe(file);
  }
}
