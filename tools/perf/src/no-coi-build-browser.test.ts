import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

/**
 * Answers what a boot sends (the page's ready mark in its title) and, once the page is made, reports
 * it and a worker attached (flat sessions); each method it gets, a line in `log`.
 */
function bootingChrome(name: string, log: string, prelude = '') {
  const ws = createRequire(import.meta.url).resolve('ws');
  return hungChrome(
    name,
    `${prelude}
const { appendFileSync } = require('node:fs');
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
  appendFileSync(${JSON.stringify(log)}, method + '\\n');
  socket.send(JSON.stringify({ id, result: results[method] ?? {} }));
  if (method !== 'Target.createTarget') return;
  for (const [sessionId, type] of [['page', 'page'], ['worker', 'worker']]) {
    const targetInfo = { targetId: sessionId, type, title: '', url: 'http://127.0.0.1/', attached: true };
    socket.send(JSON.stringify({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo, waitingForDebugger: false } }));
  }
}));`,
  );
}

async function withBench<T>(
  use: (bench: Awaited<ReturnType<typeof startBenchServer>>) => Promise<T>,
) {
  const bench = await startBenchServer({
    files: new Map(),
    upstream: 'http://127.0.0.1:9/',
    cacheDir: join(dir, 'cache'),
    network: 'localhost',
  });
  try {
    return await use(bench);
  } finally {
    await bench.close();
  }
}

const methods = (log: string) => readFileSync(log, 'utf8').trim().split('\n');

describe('bootRun', () => {
  it('sends only browser-level commands, attach events answered too: no inspector on page or workers', async () => {
    const log = join(dir, 'boots.log');
    const executable = bootingChrome('boots.cjs', log);
    const run = await withBench((bench) =>
      bootRun({ server: bench, persistence: 'ephemeral', deadlineMs: 10_000, executable }),
    );
    expect(run.bootMs).toBe(123);
    expect(methods(log)).toContain('Target.createTarget');
    expect(
      methods(log).filter((method) => !/^(Target\.|Browser\.getVersion$)/u.test(method)),
    ).toEqual([]);
  });

  it('fails a run whose Chrome is still there at the deadline after a boot', async () => {
    const log = join(dir, 'stays.log');
    const executable = bootingChrome('stays.cjs', log, "process.on('SIGTERM', () => {});");
    const run = withBench((bench) =>
      bootRun({ server: bench, persistence: 'ephemeral', deadlineMs: 1000, executable }),
    );
    await expect(run).rejects.toThrow('a run took over 1 s');
    // The boot's last command: it ended before the deadline, the exit is what timed out.
    expect(methods(log)).toContain('Browser.getVersion');
  });
});
