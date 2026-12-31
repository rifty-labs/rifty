import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { type Browser, type Frame, type Page, expect } from '@playwright/test';
import { serveByNode } from './node-server.ts';

const dirOf = (name: string) => new URL(`./${name}/`, import.meta.url);
const filesOf = (name: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    readdirSync(dirOf(name)).map((file) => [
      file,
      readFileSync(new URL(file, dirOf(name)), 'utf8'),
    ]),
  );

/**
 * A page and its server: bodies that come in parts, clients that leave, a slow reader, a server whose
 * process ends. The page leaves `globalThis.result`, and `never`: a request that has no answer yet.
 */
export const previewStreamFiles = filesOf('preview-streams');
/** The same of whole documents: their charsets, their codings and what is wrong with those. */
export const previewDocumentFiles = filesOf('preview-documents');
/** WebSockets of a page and of its Workers, and a server whose process ends and starts again. */
export const previewSocketFiles = filesOf('preview-sockets');
/** Workers of a blob that name WebSocket and declare a name of the browser's at their top. */
export const previewShadowedFiles = filesOf('preview-shadowed');

/** Bodies in every `content-encoding`, asked for by nobody. */
export const previewCodedFiles = filesOf('preview-coded');

/** HTML that a page fetches: what it gets, and the documents it makes of it. */
export const previewFetchedFiles = filesOf('preview-fetched');

export const previewStreamsInNode = (browser: Browser, query: string) =>
  inNode(browser, 'preview-streams', query);
/** An event stream its server breaks by `res.destroy()`, asked for in each way a page can. */
export const previewStreamBreakFiles = filesOf('preview-stream-breaks');
export const previewStreamBreaksInNode = (browser: Browser) =>
  inNode(browser, 'preview-stream-breaks', '');
export const previewDocumentsInNode = (browser: Browser) =>
  inNode(browser, 'preview-documents', '');
/** The next page of a tab, which Chromium loaded ahead by the tab's rules: how it came, what its WebSocket says. */
export async function prefetchedByRules(page: Page, url: string): Promise<unknown> {
  const tab = await page.context().newPage();
  await tab.goto(new URL('empty', url).href);
  await tab.evaluate(async () => {
    const rules = document.createElement('script');
    rules.type = 'speculationrules';
    rules.text = JSON.stringify({ prefetch: [{ urls: ['child'], eagerness: 'immediate' }] });
    document.head.append(rules);
    await fetch('prefetched');
  });
  await tab.evaluate(() => {
    location.href = 'child';
  });
  await tab.waitForURL('**/child');
  const seen = await tab.evaluate(async () => {
    const [navigation] = performance.getEntriesByType('navigation');
    const socket = new WebSocket(`ws://${location.host}/ws`);
    const said = await new Promise((resolve) => {
      socket.onmessage = ({ data }) => resolve(data);
      socket.onerror = () => resolve('error');
    });
    return [(navigation as { deliveryType?: string } | undefined)?.deliveryType, said];
  });
  await tab.close();
  return seen;
}

/** Node's, but for the documents the preview's script does not get into in time (compat). */
export const previewFetchedExpected = async (browser: Browser) => {
  const node = (await inNode(browser, 'preview-fetched', '')) as { fetched: object };
  const rules = await inNode(browser, 'preview-fetched', '', (page) =>
    prefetchedByRules(page, page.url()),
  );
  const fetched = { ...node.fetched, 'srcdoc in a shadow root': 'error WebSocket' };
  return { page: { ...node, fetched, alone: 'error WebSocket' }, rules };
};
export const previewSocketsInNode = (browser: Browser) => inNode(browser, 'preview-sockets', '');
export const previewShadowedInNode = (browser: Browser) => inNode(browser, 'preview-shadowed', '');
/** Node's, but for a page without an origin (sandboxed): the preview refuses it (compat). */
export const previewSocketsInPreview = (node: unknown) => {
  const { whom, ...rest } = node as { whom: Record<string, string[]> };
  return { ...rest, whom: { ...whom, opaque: whom.opaque?.map(() => 'error 1006') } };
};

type Seen = [status: number, headers: string, body: string | null] | string;
/** What Node gives, and where the preview differs from it. */
export async function previewCodedExpected(browser: Browser): Promise<unknown> {
  const node = (await inNode(browser, 'preview-coded', '')) as {
    answers: Record<string, { get: Seen }>;
    xhr: Record<string, unknown>;
  };
  const differs = (name: string, get: unknown) =>
    Object.assign(node.answers[name] as object, { get });
  for (const coding of ['br', 'zstd'])
    differs(coding, [
      502,
      'text/plain; charset=utf-8 |  |  |  | ',
      `Not implemented: net.preview.content-encoding (content-encoding "${coding}": the preview decodes only gzip and deflate)`,
    ]);
  // The browser's own decoder lets these pass, `DecompressionStream` does not: broken, never cut short.
  for (const name of ['long, a wrong sum', 'long, bytes behind', 'two archives in one'])
    differs(name, [200, node.answers[name]?.get[1], 'TypeError']);
  // So Chromium tells of a service worker's answer that broke, coded or not.
  for (const name of ['text said to be gzip', 'cut', 'cut, not coded']) node.xhr[name] = 'abort';
  return node;
}
/** What each request of a page tells its server, and another of the project. */
export const previewRequestFiles = filesOf('preview-requests');
export const previewRequestsInNode = (browser: Browser, outside: string) =>
  inNode(browser, 'preview-requests', '', async (page) => {
    const url = page.url().replace('?', '');
    await page.goto(`${url}start`);
    const told = { page: await resultOf(page), outside: await fromOutside(page, outside, url) };
    const open = async () => {
      await page.goto(url);
      return page;
    };
    return { ...told, through: await throughSite(open, outside, url) };
  });
/** Node's, but where the browser names no page: whose the navigation is stays unknown (compat). */
export function previewRequestsInPreview(node: unknown, site: string): unknown {
  const page = { ...(node as { page: Record<string, string> }).page };
  const own = 'http://localhost:PAGE';
  for (const [kind, inNode, here] of [
    ['linknoreferrer', '- - same-origin', '- - none'],
    ['x-linknoreferrer', '- - same-site', '- - none'],
    ['quiet-form', 'null - same-origin', 'null - cross-site'],
    ['strict-form', `${own} ${own}/ same-origin`, `${site} - cross-site`],
  ] as const) {
    const told = page[kind] ?? '';
    page[kind] = told.includes(inNode) ? told.replace(inNode, here) : `Node: ${told}`;
  }
  return page;
}
/**
 * What the server is told of a page of another site, by its referrer policy, and of a typed address, each
 * before and after a redirect.
 */
export async function fromOutside(page: Page, outside: string, url: string): Promise<unknown> {
  await page.goto(`${url}moved?k=outside-typed`);
  await page.reload();
  await page.goto(`${url}a?k=outside-typed-over`);
  for (const path of ['a', 'moved'])
    for (const [kind, method, target, policy] of [
      ['form', 'post', '', ''],
      ['form-no-referrer', 'post', '', 'no-referrer'],
      ['form-strict-origin', 'post', '', 'strict-origin'],
      ['form-unsafe-url', 'post', '', 'unsafe-url'],
      ['link', 'get', '', ''],
      ['form-over', 'post', 'over', ''],
      ['form-over-no-referrer', 'post', 'over', 'no-referrer'],
    ] as const) {
      const name = `outside-${path}-${kind}`;
      await page.goto(outside);
      let shows = page;
      if (target) {
        const opened = page.waitForEvent('popup');
        await page.evaluate(([to, target]) => void open(to, target), [`${url}a`, target] as const);
        shows = await opened;
        await shows.waitForURL(`${url}a`);
      }
      const loaded = shows.waitForURL(`**k=${name}`);
      await page.evaluate(
        ([form, policy]) => {
          const meta = document.createElement('meta');
          document.head.append(Object.assign(meta, { name: 'referrer', content: policy }));
          const sent = document.body.appendChild(
            document.createElement(form.method ? 'form' : 'a'),
          );
          Object.assign(sent, form);
          if (sent instanceof HTMLFormElement) sent.submit();
          else sent.click();
        },
        [
          method === 'post'
            ? { method, target, action: `${url}${path}?k=${name}` }
            : { href: `${url}${path}?k=${name}` },
          policy,
        ] as const,
      );
      await loaded;
      if (method === 'get') await page.reload();
      if (target) await shows.close();
    }
  return (await page.goto(`${url}outside`))?.json();
}
/**
 * The host is at `/`, its frame `program` shows a page of the program: elsewhere, then at `/` too. The
 * browser tells the two apart by their address alone. Leaves the program's `/` open.
 */
export async function fromHost(page: Page, url: string): Promise<Record<string, string>> {
  const { origin } = new URL(page.url());
  const go = (path: string, by: 'src' | 'host' | 'program' | 'link' = 'src') =>
    page.evaluate(
      ([path, url, by]) =>
        new Promise((resolve) => {
          const frame = document.getElementsByName('program')[0] as HTMLIFrameElement;
          frame.onload = resolve;
          const to = url + path;
          if (by === 'src') {
            frame.src = to;
            return;
          }
          if (by === 'link') {
            const inner = frame.contentDocument as Document;
            const link = inner.body.appendChild(inner.createElement('a'));
            link.href = `/${path}`;
            link.click();
            return;
          }
          const doc = by === 'host' ? document : (frame.contentDocument as Document);
          const form = doc.body.appendChild(doc.createElement('form'));
          if (by === 'host') form.target = 'program';
          Object.assign(form, { method: 'post', action: by === 'host' ? to : `/${path}` }).submit();
        }),
      [path, url, by] as const,
    );
  await go('h?k=outside-host');
  await go('moved?k=outside-host-moved');
  await go('h?k=outside-host-form', 'host');
  for (const [path, by] of [
    ['h?k=outside-own-at-host', 'program'],
    ['moved?k=outside-own-at-host-moved', 'program'],
    ['h?k=outside-own-at-host-link', 'link'],
    ['h?k=outside-host-at-own', 'src'],
    ['moved?k=outside-host-at-own-moved', 'src'],
    ['h?k=outside-host-at-own-form', 'host'],
  ] as const) {
    await go('');
    await go(path, by);
  }
  await go('');
  const none = 'GET localhost:PAGE - - none navigate iframe';
  const own =
    'POST localhost:PAGE http://localhost:PAGE http://localhost:PAGE/ same-origin navigate iframe';
  return {
    'outside-host': none,
    'outside-host-moved': none,
    'outside-host-form': `POST localhost:PAGE ${origin} - cross-site navigate iframe`,
    'outside-own-at-host': own,
    'outside-own-at-host-moved': own,
    // The host's own link would look the same.
    'outside-own-at-host-link': none,
    'outside-host-at-own': none,
    'outside-host-at-own-moved': none,
    // The host owns the page's origin: nothing guards the program from it.
    'outside-host-at-own-form': own,
  };
}

/** Another site: a page, and `/away`, which sends on to `to` as a login does. */
export async function openSite(): Promise<{ url: string; close(): void }> {
  const site = createHttpServer((req, res) => {
    const to = new URL(req.url ?? '', 'http://x').searchParams.get('to');
    req.resume();
    if (to) return res.writeHead(req.method === 'POST' ? 307 : 302, { location: to }).end();
    res.setHeader('content-type', 'text/html');
    return res.end('<!doctype html>');
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const { port } = site.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, close: () => site.close() };
}
/**
 * The program's page at `/` navigates to the other site, or to its own server that sends it there, and is
 * sent back. The browser then names no more of the page than its origin, the address of `/`.
 */
export async function throughSite(
  open: () => Promise<Page | Frame>,
  site: string,
  url: string,
): Promise<Record<string, string>> {
  const seen: Record<string, string> = {};
  for (const [kind, method, first] of [
    ['through-form', 'post', ''],
    ['through-link', '', ''],
    ['through-own-form', 'post', '/leave?to='],
    ['through-own-link', '', '/leave?to='],
  ] as const) {
    const view = await open();
    const away = `${site}away?to=${encodeURIComponent(`${url}a?k=${kind}`)}`;
    await view.evaluate(
      ([method, to]) => {
        const sent = document.body.appendChild(document.createElement(method ? 'form' : 'a'));
        if (sent instanceof HTMLFormElement) Object.assign(sent, { method, action: to }).submit();
        else Object.assign(sent, { href: to }).click();
      },
      [method, first ? first + encodeURIComponent(away) : away] as const,
    );
    await expect
      .poll(async () => {
        const all = await view
          .evaluate((url) => fetch(`${url}seen`).then((r) => r.json()), url)
          .catch(() => ({}));
        seen[kind] = all[kind]?.replace(/ (document|iframe)$/, '') ?? '';
        return seen[kind];
      })
      .not.toBe('');
  }
  return seen;
}
/** Node's, but for whose it was: the preview does not name the page, nor that it came by another site. */
export const throughSiteInPreview = (node: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(node).map(([kind, told]) => {
      expect(told).toContain('http://localhost:PAGE/ cross-site');
      const site = told.startsWith('POST') ? 'cross-site' : 'none';
      return [kind, told.replace('http://localhost:PAGE/ cross-site', `- ${site}`)];
    }),
  );

/** Express with a form on `/`, bare and behind helmet (`bu-preview-download` locks both). */
export const previewFormFiles = filesOf('preview-forms');
const passes = 'Origin passes, Origin or Sec-Fetch-Site passes';
/**
 * The form sent from `/`, then from the page that answers: by helmet's setting. Node's (24.16.0, Express
 * 5.3.0, helmet 9.0.0) by hand, CI installs no packages for it.
 */
export const previewForms = {
  node: {
    'no helmet': [passes, passes],
    'helmet()': [
      'Origin refused, Origin or Sec-Fetch-Site passes',
      'Origin refused, Origin or Sec-Fetch-Site passes',
    ],
    'helmet, same-origin': [passes, passes],
  },
  preview: {
    'no helmet': [passes, passes],
    // The browser names no page (compat).
    'helmet()': [
      'Origin refused, Origin or Sec-Fetch-Site refused',
      'Origin refused, Origin or Sec-Fetch-Site refused',
    ],
    'helmet, same-origin': [passes, passes],
  },
};
/** What the three applications say, each opened by `open` and its form clicked twice. */
export async function sendForms(open: (index: number) => Promise<Page | Frame>): Promise<unknown> {
  const said: Record<string, string[]> = {};
  for (const [i, guard] of Object.keys(previewForms.node).entries()) {
    const shop = await open(i);
    const answers: string[] = [];
    for (let sent = 0; sent < 2; sent++) {
      await shop.evaluate(() => {
        for (const old of document.querySelectorAll('p')) old.remove();
      });
      await shop.locator('button').click();
      answers.push(await shop.locator('p').innerText());
    }
    said[guard] = answers;
  }
  return said;
}

async function resultOf(page: Page): Promise<unknown> {
  await page.waitForFunction('globalThis.result !== undefined', undefined, { timeout: 60_000 });
  return page.evaluate('result');
}

/** The same page of a real Node server in the same browser. */
async function inNode(
  browser: Browser,
  name: string,
  query: string,
  see = resultOf,
): Promise<unknown> {
  const { ports, stop } = await serveByNode(fileURLToPath(new URL('main.mjs', dirOf(name))));
  const [port] = ports;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${port}/?${query}`);
    return await see(page);
  } finally {
    await context.close();
    stop();
  }
}
