import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  bootRun,
  connect,
  devToolsUrl,
  launchUninspected,
  runScenario,
} from './no-coi-build-browser.mjs';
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

describe('devToolsUrl', () => {
  const alive = new AbortController().signal;
  const profile = () => mkdtempSync(join(dir, 'profile-'));

  it('waits for the port and the whole path, each written later', async () => {
    const at = profile();
    const path = '/devtools/browser/0b0c6c5e-3f0d-4f0e-9a51-6f1f7e0c2d11';
    const writes = ['4321', '4321\n', `4321\n${path.slice(0, 30)}`, `4321\n${path}`];
    const pause = async () => writeFileSync(join(at, 'DevToolsActivePort'), writes.shift() ?? '');
    expect(await devToolsUrl(at, alive, { pause })).toBe(`ws://127.0.0.1:4321${path}`);
    expect(writes).toEqual([]);
  });

  it('says what did not come, and where, at its limit', async () => {
    const at = profile();
    await expect(devToolsUrl(at, alive, { limitMs: 50 })).rejects.toThrow(
      `${at}: no DevToolsActivePort file after 50 ms`,
    );
    writeFileSync(join(at, 'DevToolsActivePort'), '4321\n');
    await expect(devToolsUrl(at, alive, { limitMs: 50 })).rejects.toThrow(
      `${at}: no whole port and path in DevToolsActivePort after 50 ms: "4321\\n"`,
    );
  });

  it('says that Chromium is gone, without the wait', async () => {
    const at = profile();
    const gone = new AbortController();
    const url = devToolsUrl(at, gone.signal, { pause: async () => gone.abort() });
    await expect(url).rejects.toThrow(`${at}: Chromium ended, no DevToolsActivePort file`);
  });
});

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

/**
 * A page that reads ready as `consumer/page.ts` does (`performance.timeOrigin + bootMs`): its Worker,
 * then `/before.js`, are awaited by ready; `/after.js` is asked for by the route, after it. Each side
 * of ready is `PAUSE_MS` from the nearest request, by timer on the page's monotonic clock. The page's
 * anchor read 0.6 ms at most from the wall clock (50 edge reads, Linux, 2026-12-24; Chromium clamps
 * `timeOrigin` and `now()` to 0.1 ms), Node's is within 0.01 (`wallOrigin`); Linux moves wall −
 * monotonic only on a step: no verdict rests on a difference under 8× that.
 */
const PAUSE_MS = 5;
const PAGE_FILES = {
  '/page/page.js': `const worker = new Worker('/w.js');
const opened = new Promise((resolve) => { worker.onmessage = resolve; }).then(async () => {
  await (await fetch('/before.js')).text();
  await new Promise((resolve) => setTimeout(resolve, ${PAUSE_MS}));
  return performance.now();
});
globalThis.bench = {
  async boot() { const bootMs = await opened; return { bootMs, readyAt: performance.timeOrigin + bootMs }; },
  async applySnapshot() {
    await new Promise((resolve) => setTimeout(resolve, ${PAUSE_MS}));
    await (await fetch('/after.js')).text();
    return 0;
  },
  async write() {},
  async build() { return 0; },
  async dist() { return {}; },
  async esbuild() { return ''; },
};`,
  '/w.js': "postMessage('up');",
  '/before.js': 'export const before = true;',
  '/after.js': 'export const after = true;',
};
const pageFiles = new Map(
  Object.entries(PAGE_FILES).map(([path, text]) => [
    path,
    {
      type: 'text/javascript',
      gzip: gzipSync(text),
      etag: `"${createHash('sha256').update(text).digest('hex')}"`,
    },
  ]),
);

/**
 * Node's process clock (`performance.timeOrigin`, the wall clock at process start, + monotonic
 * `performance.now()`) away from the wall clock by `drift`, as after the OS stepped or slewed the
 * wall clock since: supplied at the OS boundary, the reading only. The wall moved before this
 * scenario: `Date.now()` read the old wall while the server module loaded. The page reads the wall
 * as it is.
 *
 * No row on a real reading reds what the supplied rows here and in `no-coi-build-server.test.ts`
 * guard: the anchor at module load, `performance.timeOrigin` as the clock, the stamp after the
 * write, the unbracketed edge. Each needs the wall clock stepped or Node off the CPU at one instant;
 * Linux gives neither on demand without stepping the machine's clock. `as they are` reds them only
 * by a race.
 */
const DRIFT_MS = 10_000;

describe('before ready, read across the page and Node clocks', () => {
  it.each([
    ['as they are', 0],
    ['Node behind the wall', -DRIFT_MS],
    ['Node ahead of the wall', DRIFT_MS],
  ])(
    'files each request on its side of ready: clocks %s',
    async (_, drift) => {
      const wall = Date.now.bind(Date);
      const timeOrigin = performance.timeOrigin;
      try {
        if (drift !== 0) {
          Object.defineProperty(performance, 'timeOrigin', {
            configurable: true,
            value: timeOrigin + drift,
          });
          vi.spyOn(Date, 'now').mockImplementation(() => wall() + drift);
        }
        vi.resetModules();
        const { startBenchServer: start } = await import('./no-coi-build-server.mjs').finally(() =>
          vi.restoreAllMocks(),
        );
        const server = await start({
          files: pageFiles,
          upstream: 'http://127.0.0.1:9/',
          cacheDir: join(dir, 'cache'),
          network: 'localhost',
        });
        try {
          const run = await runScenario({
            server,
            project: {},
            route: 'snapshot',
            snapshot: {},
            persistence: 'ephemeral',
            trace: false,
          });
          const before = ['/page/page.js', '/w.js', '/before.js'];
          expect(run.beforeReady.map(({ path }) => path)).toEqual(before);
          expect(run.sentByReady).toBe(
            before.reduce((sum, path) => sum + (pageFiles.get(path)?.gzip.length ?? 0), 0),
          );
          expect(run.untilBuilt.map(({ path }) => path)).toEqual([...before, '/after.js']);
          // Ready lies between these two: the drift is over twice as far from it as either.
          const at = (path: string) => run.untilBuilt.find((entry) => entry.path === path)?.at;
          expect(at('/after.js') - at('/before.js')).toBeLessThan(DRIFT_MS / 2);
        } finally {
          await server.close();
        }
      } finally {
        // biome-ignore lint/performance/noDelete: the own property shadows the prototype's getter
        delete (performance as { timeOrigin?: number }).timeOrigin;
      }
    },
    30_000,
  );
});
