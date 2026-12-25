/**
 * One scenario run in a fresh Chromium profile on disk (an incognito context keeps OPFS in memory).
 * CDP reads what the page cannot: the heap of every realm and, on a traced run, what each realm loads.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';

/** `packages/runtime-js/src/ipc/no-coi-child-transport.ts` NO_COI_CHILD_NAME. */
const CHILD_NAME = 'rifty-no-coi-node-child/';

function realmOf({ type, title }) {
  if (type === 'worker') return title.startsWith(CHILD_NAME) ? 'child' : 'worker';
  return type === 'service_worker' ? 'sw' : 'page';
}

/** A browser-level CDP socket: `send(method, params, sessionId)`; each event to `onEvent`. */
export async function connect(url, onEvent) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('CDP socket did not open'));
  });
  const pending = new Map();
  let lastId = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id === undefined) return void onEvent(message);
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  };
  // A closed socket answers nothing: what waits, and what is sent after, fails.
  socket.onclose = () => {
    for (const { reject } of pending.values()) reject(new Error('CDP socket closed'));
    pending.clear();
  };
  return {
    send: (method, params = {}, sessionId = undefined) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error('CDP socket closed'));
        pending.set(++lastId, { resolve, reject });
        socket.send(JSON.stringify({ id: lastId, method, params, sessionId }));
      }),
    close: () => socket.close(),
  };
}

/**
 * Playwright's launch returns once its pipe answers; Chromium writes the port file on its own time
 * (absent at 1 launch of 601, there 1 ms later). `gone`: aborted when Chromium has ended. `pause`:
 * between two readings.
 */
export async function devToolsUrl(
  profileDir,
  gone,
  { limitMs = 10_000, pause = () => sleep(5) } = {},
) {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const ended = gone.aborted;
    const late = performance.now() >= deadline;
    let text;
    try {
      text = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const [, port, path] = text?.match(/^(\d+)\n(\/devtools\/browser\/[\da-f-]{36})$/) ?? [];
    if (path !== undefined) return `ws://127.0.0.1:${port}${path}`;
    const missing =
      text === undefined
        ? 'no DevToolsActivePort file'
        : 'no whole port and path in DevToolsActivePort';
    const read = text === undefined ? '' : `: ${JSON.stringify(text)}`;
    if (ended) throw new Error(`${profileDir}: Chromium ended, ${missing}${read}`);
    if (late) throw new Error(`${profileDir}: ${missing} after ${limitMs} ms${read}`);
    await pause();
  }
}

async function attachCdp(profileDir, gone, trace) {
  const sessions = new Map();
  const loaded = { page: new Set(), worker: new Set(), child: new Set(), sw: new Set() };
  const { send, close } = await connect(await devToolsUrl(profileDir, gone), onEvent);
  const autoAttach = { autoAttach: true, waitForDebuggerOnStart: trace, flatten: true };
  // A target may be gone, or not support the domain, by the time the command arrives.
  const tell = (method, params, sessionId) => send(method, params, sessionId).catch(() => {});
  const pathOf = (url) => new URL(url).pathname;

  function onEvent(message) {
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
  }
  await send('Target.setAutoAttach', {
    ...autoAttach,
    filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}],
  });
  return {
    loaded,
    close,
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
 * 'install' (write, `npm install`); then `vite build`. `persistence` 'ephemeral' | 'required'.
 * `trace` pauses every realm at start to see all it loads: its times are not times. Resolves with
 * what happened; a failed step rejects.
 */
export async function runScenario({ server, project, route, snapshot, persistence, trace }) {
  const profileDir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-build-'));
  const browser = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    args: ['--remote-debugging-port=0'],
  });
  const gone = new AbortController();
  browser.once('close', () => gone.abort());
  try {
    const cdp = await attachCdp(profileDir, gone.signal, trace);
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

/**
 * Chrome as a user runs it, no inspector on page or workers: Playwright enables `Runtime` on every
 * target, and V8 then captures a 200-frame stack, source positions included (a whole-file re-parse
 * for a module's frame), for each error made (v8-debugger.cc `setMaxCallStackSizeToCapture`).
 * Browser-level CDP only (`Target.*`); `bootUninspected` drives it. `signal` aborted: Chrome is
 * killed, so what waits on it (its launch line, a CDP answer, its exit) fails.
 */
export async function launchUninspected({ signal, executable = chromium.executablePath() } = {}) {
  const profileDir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-build-'));
  const chrome = spawn(
    executable,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      // Chromium's test-only field trials, on by default in Chrome for Testing, not in Chrome.
      '--disable-field-trial-config',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const exited = new Promise((resolve) => chrome.once('exit', resolve));
  const kill = () => chrome.kill('SIGKILL');
  signal?.addEventListener('abort', kill, { once: true });
  const ended = async () => {
    await exited;
    signal?.removeEventListener('abort', kill);
    rmSync(profileDir, { recursive: true, force: true });
  };
  try {
    const url = await new Promise((resolve, reject) => {
      let output = '';
      chrome.stderr.on('data', (chunk) => {
        output += chunk;
        const found = /DevTools listening on (ws:\S+)/u.exec(output);
        if (found !== null) resolve(found[1]);
      });
      exited.then((code) => reject(new Error(`Chrome exited ${code}:\n${output}`)));
    });
    const listeners = new Set();
    const cdp = await connect(url, (message) => {
      for (const listener of listeners) listener(message);
    });
    return {
      send: cdp.send,
      /** `listener(message)` for each event; returns its removal. */
      on(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async close() {
        cdp.close();
        chrome.kill();
        await ended();
      },
    };
  } catch (error) {
    chrome.kill();
    await ended();
    throw error;
  }
}

/**
 * One boot run, launch to close, in `deadlineMs`: past it Chrome is killed and the run fails,
 * whatever it waited on (its launch line, a CDP answer, its exit after a boot).
 */
export async function bootRun({ server, persistence, deadlineMs, executable }) {
  const signal = AbortSignal.timeout(deadlineMs);
  try {
    const browser = await launchUninspected({ signal, executable });
    try {
      return await bootUninspected(browser, { server, persistence });
    } finally {
      await browser.close();
      signal.throwIfAborted();
    }
  } catch (error) {
    if (signal.aborted) throw new Error(`a run took over ${deadlineMs / 1000} s`, { cause: error });
    throw error;
  }
}

/**
 * One boot in a fresh `launchUninspected` browser: the page's ready mark, from its title
 * (`consumer/page.ts`), polled (a title change fires no CDP event). The page times itself.
 */
export async function bootUninspected(browser, { server, persistence }) {
  let crashed = false;
  const off = browser.on(({ method }) => {
    if (method === 'Target.targetCrashed') crashed = true;
  });
  try {
    await browser.send('Target.setDiscoverTargets', { discover: true });
    const { targetId } = await browser.send('Target.createTarget', {
      url: `${server.origin}/?storage=${persistence}`,
    });
    let title = '';
    while (!title.startsWith('bench ')) {
      if (crashed) throw new Error('the bench page crashed');
      await sleep(25);
      const { targetInfos } = await browser.send('Target.getTargets');
      title = targetInfos.find((target) => target.targetId === targetId)?.title ?? '';
    }
    const { bootMs, error } = JSON.parse(title.slice('bench '.length));
    if (error !== undefined) throw new Error(error);
    if (server.failures.length > 0) throw new Error(server.failures.join('\n'));
    return { bootMs, browserVersion: (await browser.send('Browser.getVersion')).product };
  } finally {
    off();
  }
}
