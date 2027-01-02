/** The page's ear in Node: its `Worker` is a thread that runs the same text. In Chromium: `tests/browser-unit/preview-ear.spec.ts`. */
import { resolveObjectURL } from 'node:buffer';
import { once } from 'node:events';
import { Worker as Thread } from 'node:worker_threads';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

/** What a dedicated Worker of the web has and a thread does not. */
const WEB = `const { parentPort } = require('node:worker_threads');
globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
globalThis.close = () => process.exit();
Object.defineProperty(globalThis, 'onmessage', { set: (hear) => void parentPort.on('message', (data) => hear({ data })) });
`;
/** Run in the thread ahead of the ear. */
let first = '';
const alive = new Set<Thread>();
let made = 0;
let ended = 0;
class WebWorker {
  onmessage: ((event: { data: unknown }) => void) | undefined;
  onerror: ((event: { message: string }) => void) | undefined;
  #thread: Promise<Thread>;
  constructor(url: string) {
    made++;
    this.#thread = (resolveObjectURL(url) as Blob).text().then((text) => {
      const thread = new Thread(WEB + first + text, { eval: true });
      alive.add(thread);
      thread.on('exit', () => {
        ended++;
        alive.delete(thread);
      });
      thread.on('message', (data) => this.onmessage?.({ data }));
      return thread;
    });
  }
  postMessage(data: unknown): void {
    void this.#thread.then((thread) => thread.postMessage(data));
  }
  terminate(): void {
    void this.#thread.then((thread) => thread.terminate());
  }
}

let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  made = 0;
  ended = 0;
  first = '';
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
/** The thread tells which of its channels it closes. */
const CLOSES = `{
  const told = new BroadcastChannel('ear-closes');
  const Native = BroadcastChannel;
  globalThis.BroadcastChannel = class extends Native {
    close() {
      told.postMessage(this.name);
      super.close();
    }
  };
}
`;
/** A page of its own. */
const page = async (worker: unknown = WebWorker) => {
  vi.stubGlobal('Worker', worker);
  vi.stubGlobal('document', {});
  vi.resetModules();
  return {
    ...(await import('./page-ear.ts')),
    knock: await import('./port-knock.ts'),
    ...(await import('./loopback.ts')),
    ...(await import('./preview-port.ts')),
  };
};
const peer = (name: string) => {
  const channel = new BroadcastChannel(name);
  onTestFinished(() => channel.close());
  return channel;
};
const gone = () => vi.waitFor(() => expect(alive.size).toBe(0));

it('bridges made at once share one Worker, which ends with the last of them', async () => {
  const { holdEar } = await page();
  const releases: (() => void)[] = await Promise.all([holdEar(), holdEar(), holdEar()]);
  expect([made, alive.size]).toEqual([1, 1]);
  for (const release of releases.slice(1)) release();
  releases[1]?.();
  releases.push(await holdEar());
  expect([made, alive.size]).toEqual([1, 1]);
  releases[0]?.();
  releases[3]?.();
  await gone();
  // The next one has another.
  (await holdEar())();
  expect(made).toBe(2);
  await gone();
});

it('a bridge given up before its Worker runs leaves none, and the page as it was', async () => {
  const { holdEar, knock } = await page();
  const direct = knock.openFrames;
  const release = holdEar();
  (await release)();
  await gone();
  expect(knock.openFrames).toBe(direct);
});

it('an open channel outlives its bridge, and says its last word', async () => {
  const { holdEar, knock } = await page();
  const other = peer('ear-last');
  const release = await holdEar();
  const channel = knock.openFrames('ear-last');
  release();
  // Its channel is there once a word of it is.
  const there = once(other as never, 'message');
  channel.postMessage('there');
  await there;
  const heard = once(channel as never, 'message');
  other.postMessage({ data: new Uint8Array([1, 2, 3]).subarray(1) });
  expect((await heard)[0].data).toEqual({ data: new Uint8Array([2, 3]) });
  const last = once(other as never, 'message');
  channel.postMessage('last');
  channel.close();
  expect((await last)[0].data).toBe('last');
  await gone();
});

it('two channels of a page hear each other, and none hears itself', async () => {
  const { holdEar, knock } = await page();
  const release = await holdEar();
  const [a, b] = [knock.openFrames('ear-two'), knock.openFrames('ear-two')];
  const heard: unknown[] = [];
  a.addEventListener('message', ({ data }) => heard.push(['a', data]));
  const second = once(b as never, 'message');
  a.postMessage(1);
  await second;
  const first = once(a as never, 'message');
  b.postMessage(2);
  await first;
  expect(heard).toEqual([['a', 2]]);
  // Told twice, it is closed once: the bridge still has its Worker.
  for (const each of [a, a, a, b]) each.close();
  const third = knock.openFrames('ear-two');
  const other = peer('ear-two');
  const said = once(other as never, 'message');
  third.postMessage(3);
  expect((await said)[0].data).toBe(3);
  third.close();
  release();
  await gone();
});

it('a pause of the page while its Worker starts is not its silence', async () => {
  vi.useFakeTimers({ toFake: ['setInterval'] });
  onTestFinished(() => void vi.useRealTimers());
  let up = (): void => {};
  const { holdEar } = await page(
    class {
      onmessage: ((event: object) => void) | undefined;
      constructor() {
        up = () => this.onmessage?.({ data: 0 });
      }
      postMessage() {}
    },
  );
  const held = holdEar();
  // The timer that was due runs first after it, then what the Worker said in it.
  vi.advanceTimersToNextTimer();
  up();
  await held;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(warned).not.toHaveBeenCalled();
});

it('a bridge disposed at once lets go of the Worker that starts for it', async () => {
  const { bridgeCrossRealmPreview } = await page();
  bridgeCrossRealmPreview(19_475, { table: false }).dispose();
  // The files of the bridge come first.
  await vi.waitFor(() => expect(made).toBe(1), 5_000);
  await vi.waitFor(() => expect(ended).toBe(1));
});

const Refused = class {
  onerror: ((event: object) => void) | undefined;
  constructor() {
    setTimeout(() => this.onerror?.({}));
  }
  terminate() {}
};
const Throws = class {
  constructor() {
    throw new DOMException('no', 'SecurityError');
  }
};
const Silent = class {
  static ended = 0;
  terminate() {
    Silent.ended++;
  }
};
it.each([
  ['refused', Refused, 'refused by the browser'],
  ['throws', Throws, 'no'],
  ['silent', Silent, 'silent for 5 s'],
])('a Worker that is %s: the page hears for itself, and says so once', async (_, worker, why) => {
  if (worker === Silent) vi.useFakeTimers({ toFake: ['setInterval'] });
  onTestFinished(() => void vi.useRealTimers());
  const { holdEar, knock, serveSiblingRealms, requestSiblingRealm } = await page(worker);
  const direct = knock.openFrames;
  const held = holdEar();
  if (worker === Silent) await vi.advanceTimersByTimeAsync(5_000);
  const release = await held;
  vi.useRealTimers();
  release();
  await holdEar();
  expect(knock.openFrames).toBe(direct);
  expect(warned.mock.calls.map(([, error]) => (error as Error).message)).toEqual([why]);
  if (worker === Silent) expect(Silent.ended).toBe(1);
  onTestFinished(serveSiblingRealms(19_470, () => new Response('heard')));
  const signal = new AbortController().signal;
  const request = {
    url: 'http://localhost:19470/',
    method: 'GET',
    headers: [],
    body: null,
    signal,
  };
  const answer = await requestSiblingRealm(19_470, request, 500, new Error('refused'), false);
  expect(await answer.text()).toBe('heard');
});

it('a request and its upload go by the ear, whole and in order', async () => {
  const { holdEar, serveSiblingRealms, requestSiblingRealm } = await page();
  const release = await holdEar();
  onTestFinished(
    serveSiblingRealms(19_471, async (request) => new Response(await request.arrayBuffer())),
  );
  const sent = Uint8Array.from({ length: 3_000_000 }, (_, i) => (i * 7) % 251);
  const signal = new AbortController().signal;
  const request = { url: 'http://localhost:19471/', method: 'POST', headers: [], signal };
  const answer = await requestSiblingRealm(
    19_471,
    { ...request, body: new Response(sent).body },
    500,
    new Error('refused'),
    false,
  );
  const back = new Uint8Array(await answer.arrayBuffer());
  expect(Buffer.compare(back, sent)).toBe(0);
  release();
  await gone();
});

it('where there is no page nothing starts, and nothing is said', async () => {
  const { holdEar, knock } = await page();
  vi.stubGlobal('document', undefined);
  const direct = knock.openFrames;
  (await holdEar())();
  expect([made, knock.openFrames === direct, warned.mock.calls]).toEqual([0, true, []]);
});

const get = { method: 'GET', headers: {}, body: null };

it('a file of the bridge that does not come leaves no Worker behind', async () => {
  // Before the page: Vitest registers a mock in every import that starts while it waits, each
  // when its own resolve ends; one of the bridge's late, after the next test's unmock, mocks it there.
  vi.doMock('./preview-html.ts', () => {
    throw new Error('did not come');
  });
  onTestFinished(() => void vi.doUnmock('./preview-html.ts'));
  const { bridgeCrossRealmPreview } = await page();
  const bridge = bridgeCrossRealmPreview(19_472, { table: false });
  const answer = await bridge.dispatchStruct({ ...get, url: 'http://localhost:19472/' });
  expect(answer.status).toBe(502);
  bridge.dispose();
  expect(made).toBe(0);
});

it('a request asked just before its bridge is disposed still goes by the ear', async () => {
  // Another realm's: it hears by channels of its own.
  const server = await page();
  onTestFinished(server.serveSiblingRealms(19_473, () => new Response('heard')));
  first = CLOSES;
  const closes: string[] = [];
  peer('ear-closes').onmessage = ({ data }) => closes.push(data);
  const { bridgeCrossRealmPreview, exchangeName, portName } = await page();
  const bridge = bridgeCrossRealmPreview(19_473, { table: false });
  const url = 'http://localhost:19473/';
  await (await bridge.dispatchStruct({ ...get, url })).text();
  const opened: string[] = [];
  const Native = BroadcastChannel;
  vi.stubGlobal(
    'BroadcastChannel',
    class extends Native {
      constructor(name: string) {
        super(name);
        opened.push(name);
      }
    },
  );
  const answer = bridge.dispatchStruct({ ...get, url });
  queueMicrotask(() => queueMicrotask(() => bridge.dispose()));
  expect(await (await answer).text()).toBe('heard');
  await gone();
  // The server's one, of its answer; the page has none.
  expect(opened.map((name) => name.startsWith(exchangeName('')))).toEqual([true]);
  // Two requests: the Worker keeps no channel of theirs.
  expect(closes.filter((name) => name.startsWith(exchangeName('')))).toHaveLength(2);
  expect(closes.filter((name) => name === portName(19_473))).toHaveLength(2);
});

it('a word to an exchange the page has no channel of goes by the ear too', async () => {
  const { holdEar, postOnce, exchangeName } = await page();
  const release = await holdEar();
  const other = peer(exchangeName('gone'));
  const opened = vi.fn();
  const Native = BroadcastChannel;
  vi.stubGlobal(
    'BroadcastChannel',
    class extends Native {
      constructor(name: string) {
        super(name);
        opened();
      }
    },
  );
  const heard = once(other as never, 'message');
  postOnce('gone', { type: 'reset' });
  expect((await heard)[0].data).toEqual({ type: 'reset' });
  expect(opened).not.toHaveBeenCalled();
  release();
  await gone();
});

/** A server's realm by hand: lives until `die`, has the port, and answers as `says` until then. */
const byHand = async (
  port: number,
  lib: Awaited<ReturnType<typeof page>>,
  says: (exchange: BroadcastChannel, die: () => void) => void,
) => {
  const { REALM_LOCK_PREFIX, holdPort } = await import('./realm-life.ts');
  let die!: () => void;
  const life = new Promise<void>((resolve) => {
    die = resolve;
  });
  await new Promise<void>((resolve) => {
    void navigator.locks.request(`${REALM_LOCK_PREFIX}server`, () => {
      resolve();
      return life;
    });
  });
  const letGo = holdPort(port);
  onTestFinished(letGo);
  onTestFinished(die);
  peer(lib.portName(port)).onmessage = ({ data: { requestId } }) => {
    if (requestId) says(peer(lib.exchangeName(requestId)), die);
  };
  return letGo;
};
const ask = (lib: Awaited<ReturnType<typeof page>>, port: number, method = 'GET') =>
  lib
    .requestSiblingRealm(
      port,
      {
        url: `http://localhost:${port}/`,
        method,
        headers: [],
        body: null,
        signal: new AbortController().signal,
      },
      30,
      new Error('refused'),
      false,
    )
    .then(
      (answer) => answer.text(),
      (error) => String(error.code ?? error.message),
    );

it('the Worker ends in the middle of a request: that one fails with its server, the next is answered', async () => {
  const lib = await page();
  const release = await lib.holdEar();
  await byHand(19_476, lib, (exchange, die) => {
    exchange.postMessage({ type: 'accept', realm: 'server' });
    setTimeout(async () => {
      for (const thread of alive) await thread.terminate();
      die();
    }, 100);
  });
  expect(await ask(lib, 19_476, 'POST')).toBe('ECONNRESET');
  expect(warned.mock.calls.map(([, error]) => (error as Error).message)).toEqual([
    'silent for 5 s',
  ]);
  onTestFinished(lib.serveSiblingRealms(19_477, () => new Response('heard')));
  expect(await ask(lib, 19_477)).toBe('heard');
  release();
}, 15_000);

/** The thread passes `type` on 600 ms late: longer than the last frames are waited for. */
const late = (type: string) => `const pass = globalThis.postMessage;
  globalThis.postMessage = (data, transfer) => {
    if (data?.[1]?.type === '${type}') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
    pass(data, transfer);
  };`;
const answers = (exchange: BroadcastChannel) => {
  const head = { status: 200, statusText: 'OK', headers: [], body: true };
  exchange.postMessage({ type: 'head', realm: 'server', ...head });
  exchange.postMessage({ type: 'chunk', data: new TextEncoder().encode('done') });
  exchange.postMessage({ type: 'end' });
};

it('a port let go behind an `accept` the page has not heard yet', async () => {
  first = late('accept');
  const lib = await page();
  const release = await lib.holdEar();
  let letGo = () => {};
  letGo = await byHand(19_478, lib, (exchange) => {
    exchange.postMessage({ type: 'accept', realm: 'server' });
    letGo();
    setTimeout(answers, 900, exchange);
  });
  expect(await ask(lib, 19_478, 'POST')).toBe('done');
  release();
  await gone();
});

it('a dead server has said its last though the ear is slow to pass it on', async () => {
  first = late('chunk');
  const lib = await page();
  const release = await lib.holdEar();
  await byHand(19_474, lib, (exchange, die) => {
    answers(exchange);
    die();
  });
  expect(await ask(lib, 19_474)).toBe('done');
  release();
  await gone();
});

it('a channel closed as it is heard out does not make its Worker a dead one', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => void vi.useRealTimers());
  const { holdEar, knock } = await page();
  const release = await holdEar();
  const channel = knock.openFrames('ear-closed');
  const settled = channel.settled?.();
  channel.close();
  const after = channel.settled?.();
  await vi.advanceTimersByTimeAsync(10_000);
  await Promise.all([settled, after]);
  expect([alive.size, warned.mock.calls]).toEqual([1, []]);
  release();
  await gone();
});

it('a Worker that ended is told of once, whoever waits for it, and leaves no clock', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => void vi.useRealTimers());
  const { holdEar, knock } = await page();
  const release = await holdEar();
  const channels = [knock.openFrames('ear-dead'), knock.openFrames('ear-dead')];
  for (const thread of alive) await thread.terminate();
  const settled = channels.map((channel) => channel.settled?.());
  await vi.advanceTimersByTimeAsync(5_000);
  await Promise.all(settled);
  expect(warned.mock.calls.map(([, error]) => (error as Error).message)).toEqual([
    'silent for 5 s',
  ]);
  expect(vi.getTimerCount()).toBe(0);
  for (const channel of channels) channel.close();
  release();
});

/** The thread says an echo only when told to. */
const HELD_ECHOES = `{
  const next = new BroadcastChannel('ear-next');
  const pass = globalThis.postMessage;
  const held = [];
  globalThis.postMessage = (data, transfer) =>
    data.length === 1 ? held.push(data) : pass(data, transfer);
  next.onmessage = () => pass(held.shift());
}
`;
it('a Worker is silent from its last word on, not from the ask: a page behind it keeps it', async () => {
  first = HELD_ECHOES;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  onTestFinished(() => void vi.useRealTimers());
  const { holdEar, knock } = await page();
  const release = await holdEar();
  const next = peer('ear-next');
  const other = peer('ear-other');
  const channels = [knock.openFrames('ear-behind'), knock.openFrames('ear-other')] as const;
  // The Worker has its channels.
  const there = once(other as never, 'message');
  channels[1].postMessage('there');
  await there;
  const ended: string[] = [];
  const wait = (name: string) => channels[0].settled?.().then(() => ended.push(name));
  const waits = [wait('first'), wait('second'), wait('third')];
  await vi.advanceTimersByTimeAsync(4_000);
  next.postMessage('');
  await waits[0];
  await vi.advanceTimersByTimeAsync(4_000);
  // A frame, of another channel.
  const heard = once(channels[1] as never, 'message');
  other.postMessage('frame');
  await heard;
  await vi.advanceTimersByTimeAsync(4_000);
  next.postMessage('');
  await waits[1];
  // Those that are over have no clock.
  expect([ended, vi.getTimerCount(), warned.mock.calls]).toEqual([['first', 'second'], 1, []]);
  // It says no more.
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warned).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  await waits[2];
  expect(warned.mock.calls.map(([, error]) => (error as Error).message)).toEqual([
    'silent for 5 s',
  ]);
  expect(vi.getTimerCount()).toBe(0);
  for (const channel of channels) channel.close();
  release();
  await gone();
});
