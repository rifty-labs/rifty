import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Browser } from '@playwright/test';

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

/** The same page of a real Node server in the same browser. */
async function inNode(browser: Browser, name: string, query: string): Promise<unknown> {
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
    await page.waitForFunction('globalThis.result !== undefined', undefined, { timeout: 60_000 });
    return await page.evaluate('result');
  } finally {
    await context.close();
    process.kill(-(server.pid as number), 'SIGKILL');
  }
}
