/**
 * One scenario run in a fresh Chromium profile on disk (an incognito context keeps OPFS in memory).
 * CDP reads what the page cannot: the heap of every realm and, on a traced run, what each realm loads.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

/** `packages/runtime-js/src/ipc/no-coi-child-transport.ts` NO_COI_CHILD_NAME. */
const CHILD_NAME = 'rifty-no-coi-node-child/';

function realmOf({ type, title }) {
  if (type === 'worker') return title.startsWith(CHILD_NAME) ? 'child' : 'worker';
  return type === 'service_worker' ? 'sw' : 'page';
}

async function attachCdp(profileDir, trace) {
  const [port, path] = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('CDP socket did not open'));
  });
  const pending = new Map();
  const sessions = new Map();
  const loaded = { page: new Set(), worker: new Set(), child: new Set(), sw: new Set() };
  let lastId = 0;
  const send = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      pending.set(++lastId, { resolve, reject });
      socket.send(JSON.stringify({ id: lastId, method, params, sessionId }));
    });
  const autoAttach = { autoAttach: true, waitForDebuggerOnStart: trace, flatten: true };
  // A target may be gone, or not support the domain, by the time the command arrives.
  const tell = (method, params, sessionId) => send(method, params, sessionId).catch(() => {});
  const pathOf = (url) => new URL(url).pathname;

  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id !== undefined) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    const { method, params } = message;
    if (method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = params;
      const realm = realmOf(targetInfo);
      sessions.set(sessionId, realm);
      // Its creator's session reports a worker's own script; the worker is who loads it.
      if (realm !== 'page') loaded[realm].add(pathOf(targetInfo.url));
      tell('Target.setAutoAttach', autoAttach, sessionId);
      if (!trace) return;
      tell('Network.enable', {}, sessionId);
      tell('Runtime.runIfWaitingForDebugger', {}, sessionId);
    } else if (method === 'Target.detachedFromTarget') {
      sessions.delete(params.sessionId);
    } else if (method === 'Network.requestWillBeSent') {
      if (/^https?:/u.test(params.request.url))
        loaded[sessions.get(message.sessionId)]?.add(pathOf(params.request.url));
    }
  };
  await send('Target.setAutoAttach', {
    ...autoAttach,
    filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}],
  });
  return {
    loaded,
    close: () => socket.close(),
    version: async () => (await send('Browser.getVersion')).product,
    /** Live bytes after a full GC: JS objects; ArrayBuffers and strings V8 keeps outside the heap. */
    async heap(realm) {
      const ids = [...sessions].filter(([, name]) => name === realm).map(([id]) => id);
      const readings = await Promise.all(
        ids.map(async (id) => {
          await send('HeapProfiler.collectGarbage', {}, id);
          return send('Runtime.getHeapUsage', {}, id);
        }),
      );
      // The launch page is a second, empty `page` target: the bench page is the larger one.
      const [live] = readings.sort((a, b) => b.usedSize - a.usedSize);
      if (live === undefined) throw new Error(`no live ${realm} realm`);
      return { jsHeap: live.usedSize, backing: live.backingStorageSize };
    },
  };
}

/**
 * `route` 'snapshot' (apply `snapshot` `{ assetUrl, snapshotId, templateId }`, write the sources) |
 * 'install' (write, `npm install`); then `vite build`. 'boot': ready, nothing after it.
 * `persistence` 'ephemeral' | 'required'.
 * `trace` pauses every realm at start to see all it loads: its times are not times. Resolves with
 * what happened; a failed step rejects.
 */
export async function runScenario({ server, project, route, snapshot, persistence, trace }) {
  const profileDir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-build-'));
  const browser = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    args: ['--remote-debugging-port=0'],
  });
  try {
    const cdp = await attachCdp(profileDir, trace);
    const page = await browser.newPage();
    const crashed = new Promise((_, reject) => {
      page.on('pageerror', reject);
      page.on('crash', () => reject(new Error('the bench page crashed')));
    });
    crashed.catch(() => {});
    const call = (name, argument) =>
      Promise.race([
        crashed,
        page.evaluate(([method, value]) => globalThis.bench[method](value), [name, argument]),
      ]);
    const memory = async () => ({ page: await cdp.heap('page'), worker: await cdp.heap('worker') });

    const response = await page.goto(`${server.origin}/?storage=${persistence}`);
    for (const header of ['cross-origin-opener-policy', 'cross-origin-embedder-policy']) {
      if (response.headers()[header] !== undefined) throw new Error(`the page was sent ${header}`);
    }
    const { bootMs, readyAt } = await call('boot');
    if (route === 'boot') {
      const browserVersion = await cdp.version();
      cdp.close();
      if (server.failures.length > 0) throw new Error(server.failures.join('\n'));
      return { time: { bootMs }, browserVersion };
    }
    const afterBoot = await memory();
    const steps = {};
    if (route === 'snapshot') {
      steps.applyMs = await call('applySnapshot', snapshot);
      await call('write', project);
    } else {
      await call('write', project);
      steps.installMs = await call('install');
    }
    const buildMs = await call('build');
    const requestsAtBuilt = server.log.length;
    const afterBuild = await memory();
    const dist = await call('dist');
    const esbuild = await call('esbuild');
    const browserVersion = await cdp.version();
    cdp.close();
    if (server.failures.length > 0) throw new Error(server.failures.join('\n'));
    return {
      time: { bootMs, ...steps, buildMs },
      memory: { afterBoot, afterBuild },
      // By arrival: what the Worker fetches beside opening can be asked for before ready.
      beforeReady: server.log.filter(({ at }) => at <= readyAt),
      // rifty's bytes on the wire when ready came, whatever ready waited for.
      sentByReady: server.log
        .flatMap(({ sent = [] }) => sent)
        .reduce((sum, [time, bytes]) => (time <= readyAt ? sum + bytes : sum), 0),
      untilBuilt: server.log.slice(0, requestsAtBuilt),
      loaded: cdp.loaded,
      dist,
      esbuild,
      browserVersion,
    };
  } finally {
    await browser.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
}
