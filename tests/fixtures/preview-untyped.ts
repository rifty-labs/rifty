import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page, expect } from '@playwright/test';
import { openFrame } from '../browser-unit/fixtures/page-address.ts';
import { saved } from './preview-download.ts';

const dir = new URL('./preview-untyped/', import.meta.url);
/** A server whose answers name no type, and the page that shows them in frames. */
export const untypedFiles: Readonly<Record<string, string>> = Object.fromEntries(
  ['main.mjs', 'page.html'].map((name) => [name, readFileSync(new URL(name, dir), 'utf8')]),
);

type Seen = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
interface Shown {
  readonly seen: Seen;
  readonly downloads: readonly string[];
  /** Where the preview's script is. */
  readonly scripted: readonly string[];
}

/** What a browser shows, saves and tells of them: of a real Node server, or of the preview at `url`. */
async function shownOf(page: Page, url: string): Promise<Shown> {
  const downloads: Promise<string>[] = [];
  page.on('download', (download) => downloads.push(saved(download)));
  const frame = await openFrame(page, url, 'program');
  await frame.waitForFunction('globalThis.result !== undefined', undefined, { timeout: 100_000 });
  const { seen, scripted } = (await frame.evaluate('result')) as Pick<Shown, 'seen' | 'scripted'>;
  const tabs: Record<string, string> = {};
  const inTabs: string[] = [];
  for (const name of ['html', 'html, charset in the body', 'text', 'html, nosniff']) {
    const tab = await page.context().newPage();
    const at = new URL(`${url}case?name=${encodeURIComponent(name)}`, page.url()).href;
    // A file to save is an error of `goto`, and leaves the tab empty.
    await tab.goto(at).catch(() => {});
    const [state, script] = await tab.evaluate(() => {
      for (const it of document.querySelectorAll('script[data-rifty-ws-bridge]')) it.remove();
      const { contentType, characterSet, documentElement } = document;
      return [
        `${contentType} ${characterSet} ${documentElement.textContent}`,
        '__riftyWebSocketBridgeInstalled' in window,
      ] as const;
    });
    tabs[name] = state;
    if (script) inTabs.push(`tab ${name}`);
    await tab.close();
  }
  return {
    seen: { ...seen, tabs },
    downloads: (await Promise.all(downloads)).sort(),
    scripted: [...scripted, ...inTabs].sort(),
  };
}

async function inNode(browser: Browser): Promise<Shown> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await once(probe.close(), 'close');
  const server = spawn(process.execPath, ['main.mjs', String(port)], {
    cwd: fileURLToPath(dir),
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const context = await browser.newContext();
  try {
    await once(server.stdout, 'data');
    const page = await context.newPage();
    await page.goto(`http://localhost:${port}/names`);
    return await shownOf(page, `http://localhost:${port}/`);
  } finally {
    await context.close();
    server.kill('SIGKILL');
  }
}

/** The preview has no decoder for these: it says so, where Chromium saves what a service worker left coded. */
const REFUSED = Object.fromEntries(
  ['html, br', 'json, br', 'html, zstd', 'json, zstd'].map((name) => [
    name,
    expect.stringMatching(/^text\/plain UTF-8 .*an answer without a content-type with/),
  ]),
);

/**
 * The preview at `url` shows what localhost does, and its script is in all this very browser took for
 * HTML and in nothing else: a browser with another rule fails here.
 */
export async function showsAsNode(page: Page, browser: Browser, url: string): Promise<void> {
  const node = await inNode(browser);
  expect(node.scripted).toEqual([]);
  const seen: Seen = { ...node.seen, cases: { ...node.seen.cases, ...REFUSED } };
  const html = (kind: string, prefix = '') =>
    Object.entries(seen[kind] ?? {})
      .filter(([, state]) => String(state).startsWith('text/html'))
      .map(([name]) => prefix + name);
  expect(await shownOf(page, url)).toEqual({
    downloads: node.downloads,
    seen,
    scripted: [...html('bodies'), ...html('cases'), ...html('tabs', 'tab ')].sort(),
  });
}
