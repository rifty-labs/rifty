import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { bootRun, connect, launchUninspected } from './no-coi-build-browser.mjs';
import { startBenchServer } from './no-coi-build-server.mjs';

let server: WebSocketServer | undefined;
afterEach(() => server?.close());

describe('CDP socket', () => {
  it('fails what waits, and what is sent after, when the browser end closes', async () => {
    server = new WebSocketServer({ port: 0 });
    await new Promise((resolve) => server?.once('listening', resolve));
    // A browser that dies with a command unanswered.
    server.on('connection', (socket) => socket.once('message', () => socket.terminate()));
    const { port } = server.address() as AddressInfo;
    const cdp = await connect(`ws://127.0.0.1:${port}`, () => {});
    await expect(cdp.send('Target.getTargets')).rejects.toThrow('CDP socket closed');
    await expect(cdp.send('Target.getTargets')).rejects.toThrow('CDP socket closed');
  });
});

/** Stand-ins for a hung Chrome (the browser is the boundary): executables that ignore Chrome's switches. */
const dir = mkdtempSync(join(tmpdir(), 'rifty-hung-chrome-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function hungChrome(name: string, body: string) {
  const path = join(dir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}\nsetInterval(() => {}, 1000);\n`);
  chmodSync(path, 0o755);
  return path;
}

describe('launchUninspected signal', () => {
  it('kills a Chrome that never prints its DevTools line', async () => {
    const executable = hungChrome('silent.cjs', '');
    const launched = launchUninspected({ signal: AbortSignal.timeout(300), executable });
    await expect(launched).rejects.toThrow('Chrome exited');
  });

  it('kills a Chrome that leaves a CDP command unanswered', async () => {
    const ws = createRequire(import.meta.url).resolve('ws');
    const executable = hungChrome(
      'mute.cjs',
      `const { WebSocketServer } = require(${JSON.stringify(ws)});
const server = new WebSocketServer({ port: 0 }, () =>
  console.error(\`DevTools listening on ws://127.0.0.1:\${server.address().port}/devtools/browser/x\`));`,
    );
    const browser = await launchUninspected({ signal: AbortSignal.timeout(500), executable });
    await expect(browser.send('Target.getTargets')).rejects.toThrow('CDP socket closed');
    await browser.close();
  });
});

describe('bootRun', () => {
  it('fails a run whose Chrome is still there at the deadline after a boot', async () => {
    const ws = createRequire(import.meta.url).resolve('ws');
    // Boots (the page's ready mark in its title), then ignores SIGTERM.
    const executable = hungChrome(
      'stays.cjs',
      `process.on('SIGTERM', () => {});
const { WebSocketServer } = require(${JSON.stringify(ws)});
const results = {
  'Target.createTarget': { targetId: 't' },
  'Target.getTargets': { targetInfos: [{ targetId: 't', title: 'bench {"bootMs":123}' }] },
  'Browser.getVersion': { product: 'stand-in' },
};
const server = new WebSocketServer({ port: 0 }, () =>
  console.error(\`DevTools listening on ws://127.0.0.1:\${server.address().port}/devtools/browser/x\`));
server.on('connection', (socket) => socket.on('message', (data) => {
  const { id, method } = JSON.parse(data);
  socket.send(JSON.stringify({ id, result: results[method] ?? {} }));
}));`,
    );
    const bench = await startBenchServer({
      files: new Map(),
      upstream: 'http://127.0.0.1:9/',
      cacheDir: join(dir, 'cache'),
      network: 'localhost',
    });
    try {
      const run = bootRun({
        server: bench,
        persistence: 'ephemeral',
        deadlineMs: 1000,
        executable,
      });
      await expect(run).rejects.toThrow('a run took over 1 s');
    } finally {
      await bench.close();
    }
  });
});
