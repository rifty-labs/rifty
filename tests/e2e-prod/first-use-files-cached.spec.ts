import { type IncomingMessage, createServer, request as hostRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import {
  bootStarter,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
} from '../e2e/helpers/playground.ts';

/** The site behind a server that sees what the browser's cache does not answer. */
async function countedSite(target: string) {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? '');
    const forwarded = hostRequest(
      new URL(request.url ?? '/', target),
      { method: request.method, headers: request.headers },
      (answer: IncomingMessage) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    forwarded.on('error', () => response.destroy());
    request.pipe(forwarded);
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  return {
    asked,
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

test('a program reads the files of its first use from the network once', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const site = await countedSite(baseURL as string);
  const context = await browser.newContext({ baseURL: site.origin });
  try {
    const page = await context.newPage();
    await bootStarter(page, 'project-files');
    await openShellTerminal(page);
    // The files requested by a start of Vite.
    const start = async (port: number) => {
      await runTerminalLineSettled(page, 'true');
      const from = site.asked.length;
      await runTerminalLine(page, `vite --port ${port}`);
      await expect
        .poll(() => terminalBuffer(page), { timeout: 60_000 })
        .toMatch(new RegExp(`localhost:${port}`, 'u'));
      const files = site.asked.slice(from).filter((path) => path.startsWith('/assets/'));
      await page.keyboard.insertText('q');
      await page.keyboard.press('Enter');
      return files;
    };
    await start(5191);
    expect(site.asked.filter((path) => path.includes('/node-assert'))).toEqual([
      expect.stringMatching(/^\/assets\/node-assert-[\w-]{8}\.js$/u),
    ]);
    expect(await start(5192)).toEqual([]);
  } finally {
    await context.close();
    site.close();
  }
});
