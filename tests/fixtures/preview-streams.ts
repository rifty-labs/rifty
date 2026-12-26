import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Browser } from '@playwright/test';

const dir = new URL('./preview-streams/', import.meta.url);

/**
 * A page and its server: bodies that come in parts, clients that leave, a slow reader, a server whose
 * process ends. The page leaves `globalThis.result`, and `never`: a request that has no answer yet.
 */
export const previewStreamFiles: Readonly<Record<string, string>> = Object.fromEntries(
  readdirSync(dir).map((name) => [name, readFileSync(new URL(name, dir), 'utf8')]),
);

/** The same page of a real Node server in the same browser. */
export async function previewStreamsInNode(browser: Browser, query: string): Promise<unknown> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await once(probe.close(), 'close');
  const server = spawn(process.execPath, ['main.mjs', String(port)], {
    cwd: fileURLToPath(dir),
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
