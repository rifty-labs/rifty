import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from '@playwright/test';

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

/** Bodies in every `content-encoding`, asked for by nobody. */
export const previewCodedFiles = filesOf('preview-coded');

/** HTML that a page fetches: what it gets, and the documents it makes of it. */
export const previewFetchedFiles = filesOf('preview-fetched');

export const previewStreamsInNode = (browser: Browser, query: string) =>
  inNode(browser, 'preview-streams', query);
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

/**
 * Node's, but for the documents the preview's script does not get into in time, and for the project's
 * other port without cross-origin isolation (compat).
 */
export const previewFetchedExpected = async (browser: Browser, isolated: boolean) => {
  const node = (await inNode(browser, 'preview-fetched', '')) as { fetched: object; whose: object };
  const rules = await inNode(browser, 'preview-fetched', '', (page) =>
    prefetchedByRules(page, page.url()),
  );
  const fetched = { ...node.fetched, 'srcdoc in a shadow root': 'error WebSocket' };
  const whose = isolated
    ? node.whose
    : Object.fromEntries(Object.entries(node.whose).filter(([way]) => !way.endsWith('/to-other')));
  return { page: { ...node, fetched, whose, alone: 'error WebSocket' }, rules };
};
export const previewSocketsInNode = (browser: Browser) => inNode(browser, 'preview-sockets', '');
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

/** The same page of a real Node server in the same browser. */
async function inNode(
  browser: Browser,
  name: string,
  query: string,
  see = async (page: Page): Promise<unknown> => {
    await page.waitForFunction('globalThis.result !== undefined', undefined, { timeout: 60_000 });
    return page.evaluate('result');
  },
): Promise<unknown> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await once(probe.close(), 'close');
  const server = spawn(process.execPath, ['main.mjs', String(port)], {
    cwd: fileURLToPath(dirOf(name)),
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const context = await browser.newContext();
  try {
    await once(server.stdout, 'data');
    const page = await context.newPage();
    await page.goto(`http://localhost:${port}/?${query}`);
    return await see(page);
  } finally {
    await context.close();
    process.kill(-(server.pid as number), 'SIGKILL');
  }
}
