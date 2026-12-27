import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, expect } from '@playwright/test';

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

export const previewStreamsInNode = (browser: Browser, query: string) =>
  inNode(browser, 'preview-streams', query);
export const previewDocumentsInNode = (browser: Browser) =>
  inNode(browser, 'preview-documents', '');
export const previewSocketsInNode = (browser: Browser) => inNode(browser, 'preview-sockets', '');
/** Node's, but for a page without an origin (a sandboxed frame): the preview refuses it (compat). */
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
  // The script goes into fetched HTML too (`tests/browser-unit/preview-documents.spec.ts`).
  for (const name of ['html', 'document in gzip', 'document in both'])
    differs(name, expect.anything());
  return node;
}
/** What each request of a page tells its server, and another of the project. */
export const previewRequestFiles = filesOf('preview-requests');
export const previewRequestsInNode = (browser: Browser, outside: string) =>
  inNode(browser, 'preview-requests', '', (page, url) => fromOutside(page, outside, url));
/** Node's, but for a link that names no referrer to another port: nobody tells whose it is (compat). */
export const previewRequestsInPreview = (node: unknown) => {
  const seen = node as Record<string, string>;
  return {
    ...seen,
    'x-linknoreferrer': seen['x-linknoreferrer']?.replace('same-site', 'none'),
  };
};
/** A page of another site sends a form and follows a link to `url`: what the server is told. */
export async function fromOutside(page: Page, outside: string, url: string): Promise<unknown> {
  for (const kind of ['form', 'link']) {
    await page.goto(outside);
    const loaded = page.waitForURL(`**k=outside-${kind}`);
    await page.evaluate(
      ([kind, address]) => {
        const form = document.body.appendChild(document.createElement('form'));
        const link = document.body.appendChild(document.createElement('a'));
        Object.assign(form, { method: 'post', action: address });
        link.href = String(address);
        if (kind === 'form') form.submit();
        else link.click();
      },
      [kind, `${url}a?k=outside-${kind}`],
    );
    await loaded;
  }
  return (await page.goto(`${url}outside`))?.json();
}

/** The same page of a real Node server in the same browser. */
async function inNode(
  browser: Browser,
  name: string,
  query: string,
  then?: (page: Page, url: string) => Promise<unknown>,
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
    await page.goto(`http://localhost:${port}/${then ? 'start' : `?${query}`}`);
    await page.waitForFunction('globalThis.result !== undefined', undefined, { timeout: 60_000 });
    const result = await page.evaluate('result');
    if (!then) return result;
    return { page: result, outside: await then(page, `http://localhost:${port}/`) };
  } finally {
    await context.close();
    process.kill(-(server.pid as number), 'SIGKILL');
  }
}
