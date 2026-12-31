/**
 * The page's ear (ADR-0740) stalls in its delivery to the page, as a busy or paused page has it: each
 * wait for what the ear heard by then (`settled`) ends with its own echo, not with an earlier one.
 * Fault: the dedicated Worker → page boundary holds its messages, in their order, then lets them out
 * one a task. Both sides run as shipped.
 */
import { type Page, expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

const net = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/net/src`;
const PORT = 4751;

/** Server Workers in a tab of their own; `said` is their word with the test, `ran` what they told of. */
const servers = async (page: Page) => {
  const tab = await page.context().newPage();
  await gotoHarness(tab);
  await tab.evaluate(() => {
    const said = new BroadcastChannel('ear-echoes');
    const ran: string[] = [];
    said.onmessage = ({ data }) => ran.push(data);
    Object.assign(globalThis, { said, ran });
  });
  return tab;
};
const serve = (tab: Page, source: string, name = 'server') =>
  tab.evaluate(
    async ([net, source, name, port]) => {
      const at = (path: string) => JSON.stringify(new URL(net + path, location.href).href);
      const text = `import { serveSiblingRealms } from ${at('/cross-realm/loopback.ts')};
        const said = new BroadcastChannel('ear-echoes');
        const told = new Promise((resolve) => { said.onmessage = ({ data }) => data === 'answer' && resolve(); });
        ${source}
        postMessage('ready');`;
      const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
      const worker = new Worker(url, { type: 'module' });
      await new Promise((resolve, reject) => {
        worker.onmessage = resolve;
        worker.onerror = ({ message }) => reject(new Error(message));
      });
      Object.assign(globalThis, { [name]: worker });
      const held = async () =>
        (await navigator.locks.query()).held?.some((lock) => lock.name === `rifty:port:${port}`);
      while (!(await held())) await new Promise((resolve) => setTimeout(resolve, 10));
    },
    [net, source, name, PORT] as const,
  );
const tell = (tab: Page, word: string) =>
  tab.evaluate(
    (word) => (globalThis as unknown as { said: BroadcastChannel }).said.postMessage(word),
    word,
  );
const ran = (tab: Page) => tab.evaluate(() => (globalThis as unknown as { ran: string[] }).ran);
const kill = (tab: Page, name = 'server') =>
  tab.evaluate(
    (name) => (globalThis as unknown as Record<string, Worker>)[name]?.terminate(),
    name,
  );

/** One-shot: `server.close()` in its handler, an answer, then its realm ends (by the test). */
const ONE_SHOT = `const stop = serveSiblingRealms(${PORT}, async (request) => {
  stop();
  const body = await request.text();
  said.postMessage('ran');
  await told;
  // Node's server sends no body to a HEAD.
  return new Response(request.method === 'HEAD' ? null : 'done' + body);
});`;

/** The Worker of the page's ear, its messages to the page through a gate the test opens and shuts. */
const gated = (page: Page) =>
  page.evaluate(() => {
    type Said = [number, { type?: string; realm?: string }?];
    const Native = Worker;
    const names = new Map<number, string>();
    /** Kinds of what came on an exchange's channel: a frame's type or `echo`, with the channel's id. */
    const came: [string, number][] = [];
    const asks: number[] = [];
    const queue: MessageEvent[] = [];
    let at: string | undefined;
    let holding = false;
    let draining = false;
    let deliver: ((event: MessageEvent) => void) | undefined;
    let realm: string | undefined;
    const kind = (data: unknown): string | undefined => {
      if (!Array.isArray(data)) return undefined;
      const [id, ...said] = data as Said;
      if (!names.get(id)?.startsWith('rifty:loopback:')) return undefined;
      return said.length ? said[0]?.type : 'echo';
    };
    globalThis.Worker = class extends Native {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name !== 'rifty preview') return;
        const post = this.postMessage.bind(this) as (word: unknown) => void;
        this.postMessage = (word: { id?: number; name?: string; echo?: true }) => {
          if (word.id !== undefined && word.name !== undefined) names.set(word.id, word.name);
          if (word.echo && word.id !== undefined) asks.push(word.id);
          post(word);
        };
        Object.defineProperty(this, 'onmessage', {
          get: () => deliver,
          set: (hear) => {
            deliver = hear;
          },
        });
        this.addEventListener('message', (event) => {
          const of = kind(event.data);
          if (of !== undefined) {
            came.push([of, (event.data as Said)[0]]);
            if (of === 'accept') realm ??= (event.data as Said)[1]?.realm;
            if (!holding && of === at) holding = true;
          }
          if (holding || draining || queue.length > 0) queue.push(event);
          else deliver?.(event);
        });
      }
    };
    const gate = {
      hold: (kind: string) => {
        at = kind;
      },
      came: (kind: string) => came.filter(([of]) => of === kind).length,
      /** Of each exchange that asked: the fewest echoes it asked for since `mark` asks. */
      asksSince: (mark: number) => {
        const ids = new Set(asks);
        const since = asks.slice(mark);
        return Math.min(...[...ids].map((id) => since.filter((each) => each === id).length));
      },
      asks: () => asks.length,
      echoIds: () => new Set(came.filter(([of]) => of === 'echo').map(([, id]) => id)).size,
      held: () => queue.map(({ data }) => kind(data) ?? 'other'),
      realm: () => realm,
      releaseOne: () => {
        const event = queue.shift();
        if (event) deliver?.(event);
      },
      /** The first of a `kind`, and what is ahead of it, `ms` apart by the page's clock. */
      releaseThrough: async (last: string, ms?: number) => {
        for (let event = queue.shift(); event; event = queue.shift()) {
          deliver?.(event);
          if (kind(event.data) === last) return;
          if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
        }
      },
      releaseAll: async () => {
        holding = false;
        at = undefined;
        draining = true;
        while (queue.length > 0) {
          await new Promise((resolve) => setTimeout(resolve));
          deliver?.(queue.shift() as MessageEvent);
        }
        draining = false;
      },
    };
    Object.assign(globalThis, { gate });
  });
type Gate = {
  hold(kind: string): void;
  came(kind: string): number;
  asksSince(mark: number): number;
  asks(): number;
  echoIds(): number;
  held(): string[];
  realm(): string | undefined;
  releaseOne(): void;
  releaseThrough(kind: string, ms?: number): Promise<void>;
  releaseAll(): Promise<void>;
};
const gate = <K extends keyof Gate>(page: Page, call: K, ...args: Parameters<Gate[K]>) =>
  page.evaluate(
    ([call, args]) => {
      const { gate } = globalThis as unknown as {
        gate: Record<string, (...a: unknown[]) => unknown>;
      };
      return gate[call]?.(...args);
    },
    [call, args] as const,
  ) as Promise<Awaited<ReturnType<Gate[K]>>>;

const bridge = (page: Page, port = PORT) =>
  page.evaluate(
    async ([net, port]) => {
      const { bridgeCrossRealmPreview } = await import(/* @vite-ignore */ `${net}/page.ts`);
      Object.assign(globalThis, {
        [`bridge${port}`]: bridgeCrossRealmPreview(port, { table: false }),
      });
    },
    [net, port] as const,
  );
/** `status text`; a body that errors: its error. */
const ask = (page: Page, method: string, body?: string, port = PORT) =>
  page.evaluate(
    async ([method, body, port]) => {
      const bridge = (
        globalThis as unknown as Record<
          string,
          { dispatchStruct(request: object): Promise<Response> }
        >
      )[`bridge${port}`] as { dispatchStruct(request: object): Promise<Response> };
      const bytes = body === undefined ? null : new TextEncoder().encode(body);
      const request = { url: 'http://localhost/', method, headers: {}, body: bytes };
      const answer = await bridge.dispatchStruct(request);
      const text = await answer.text().catch((error: Error) => `<${error.message}>`);
      return `${answer.status} ${text}`;
    },
    [method, body, port] as const,
  );

const setUp = async (page: Page, source = ONE_SHOT) => {
  const tab = await servers(page);
  await serve(tab, source);
  await gotoHarness(page);
  await gated(page);
  await bridge(page);
  return tab;
};

/**
 * The server sent all it has (`ends` of its `last` frame) and its realm ends; past its death every request asks
 * for its echo twice more: the later ask is past the death. Then the page has all it held.
 */
async function dieAndRelease(page: Page, tab: Page, ends = 1, last = 'end'): Promise<void> {
  await expect.poll(() => gate(page, 'came', last)).toBe(ends);
  await kill(tab);
  const realm = await gate(page, 'realm');
  const dead = () =>
    page.evaluate(
      async (realm) =>
        !(await navigator.locks.query()).held?.some(({ name }) => name === `rifty:realm:${realm}`),
      realm,
    );
  await expect.poll(dead).toBe(true);
  const mark = await gate(page, 'asks');
  await expect.poll(() => gate(page, 'asksSince', mark)).toBeGreaterThanOrEqual(2);
  const asks = await gate(page, 'asks');
  await expect.poll(() => gate(page, 'came', 'echo')).toBeGreaterThanOrEqual(asks);
  await gate(page, 'releaseAll');
}

/** Its port let go, the server's first echo is asked for and held: the page hears no more for now. */
async function stalledAfterClose(page: Page, tab: Page, method: string, body?: string) {
  await gate(page, 'hold', 'echo');
  const answer = ask(page, method, body);
  await expect.poll(() => gate(page, 'came', 'echo')).toBeGreaterThanOrEqual(1);
  await expect.poll(() => ran(tab)).toEqual(['ran']);
  return { answer };
}

// C31: an earlier echo woke the wait for the realm's death, and the answer behind it was lost.
test('a one-shot server answers a POST, closes and dies while the page is behind: the page has its answer', async ({
  page,
}) => {
  const tab = await setUp(page);
  const { answer } = await stalledAfterClose(page, tab, 'POST', ' a=1');
  await tell(tab, 'answer');
  await dieAndRelease(page, tab);
  expect(await answer).toBe('200 done a=1');
});

for (const method of ['GET', 'HEAD'])
  test(`a ${method} in that order: its answer, once`, async ({ page }) => {
    const tab = await setUp(page);
    const { answer } = await stalledAfterClose(page, tab, method);
    await tell(tab, 'answer');
    await dieAndRelease(page, tab, 1, method === 'GET' ? 'end' : 'head');
    expect(await answer).toBe(method === 'GET' ? '200 done' : '200 ');
    expect(await ran(tab)).toEqual(['ran']);
  });

test('a one-shot server and a page that is not behind', async ({ page }) => {
  const tab = await setUp(page);
  const answer = ask(page, 'POST', ' a=1');
  await expect.poll(() => ran(tab)).toEqual(['ran']);
  await tell(tab, 'answer');
  await expect.poll(() => gate(page, 'came', 'end')).toBe(1);
  await kill(tab);
  expect(await answer).toBe('200 done a=1');
});

test('a server that dies before it answers: the POST ends in 502, and is not sent again', async ({
  page,
}) => {
  const tab = await setUp(page);
  const { answer } = await stalledAfterClose(page, tab, 'POST', ' a=1');
  await kill(tab);
  const realm = await gate(page, 'realm');
  const dead = () =>
    page.evaluate(
      async (realm) =>
        !(await navigator.locks.query()).held?.some(({ name }) => name === `rifty:realm:${realm}`),
      realm,
    );
  await expect.poll(dead).toBe(true);
  const mark = await gate(page, 'asks');
  await expect.poll(() => gate(page, 'asksSince', mark)).toBeGreaterThanOrEqual(2);
  await gate(page, 'releaseAll');
  expect(await answer).toMatch(/^502 .*socket hang up/);
  expect(await ran(tab)).toEqual(['ran']);
});

test('the port is another server’s before the first one answers: the first one’s answer', async ({
  page,
}) => {
  const tab = await setUp(page);
  const { answer } = await stalledAfterClose(page, tab, 'POST', ' a=1');
  await serve(
    tab,
    `serveSiblingRealms(${PORT}, () => { said.postMessage('second ran'); return new Response('second'); });`,
    'second',
  );
  await tell(tab, 'answer');
  await expect.poll(() => gate(page, 'came', 'end')).toBe(1);
  await gate(page, 'releaseAll');
  expect(await answer).toBe('200 done a=1');
  expect(await ran(tab)).toEqual(['ran']);
  await kill(tab, 'second');
});

test('two POSTs at once to a server that closes after the second: each has its answer', async ({
  page,
}) => {
  const tab = await setUp(
    page,
    `let requests = 0;
    const stop = serveSiblingRealms(${PORT}, async (request) => {
      if (++requests === 2) stop();
      const body = await request.text();
      said.postMessage('ran');
      await told;
      return new Response('done' + body);
    });`,
  );
  await gate(page, 'hold', 'echo');
  const answers = [ask(page, 'POST', ' a=1'), ask(page, 'POST', ' a=2')];
  await expect.poll(() => gate(page, 'echoIds')).toBe(2);
  expect(await ran(tab)).toEqual(['ran', 'ran']);
  await tell(tab, 'answer');
  await dieAndRelease(page, tab, 2);
  expect(await Promise.all(answers)).toEqual(['200 done a=1', '200 done a=2']);
});

test('the head is in, the body behind an earlier echo: all of the body', async ({ page }) => {
  const tab = await setUp(
    page,
    `const stop = serveSiblingRealms(${PORT}, async (request) => {
      stop();
      await request.text();
      said.postMessage('ran');
      const body = new ReadableStream({
        start: (controller) => void told.then(() => {
          controller.enqueue(new TextEncoder().encode('done'));
          controller.close();
        }),
      });
      return new Response(body);
    });`,
  );
  await gate(page, 'hold', 'head');
  const answer = ask(page, 'POST', ' a=1');
  await expect.poll(async () => (await gate(page, 'held')).slice(0, 2)).toEqual(['head', 'echo']);
  await gate(page, 'releaseOne');
  await tell(tab, 'answer');
  await dieAndRelease(page, tab);
  expect(await answer).toBe('200 done');
});

test('a server that stays: every POST has its answer', async ({ page }) => {
  const tab = await setUp(
    page,
    `serveSiblingRealms(${PORT}, async (request) => {
      said.postMessage('ran');
      return new Response('done' + (await request.text()));
    });`,
  );
  expect([await ask(page, 'POST', ' a=1'), await ask(page, 'POST', ' a=2')]).toEqual([
    '200 done a=1',
    '200 done a=2',
  ]);
  expect(await gate(page, 'asks')).toBe(0);
  expect(await ran(tab)).toEqual(['ran', 'ran']);
});

// Its Worker talks, so it is not given up for a silent one: what is open on the page would be deaf for good.
test('an echo is behind its ask by more than 5 s of frames: the page keeps its ear, and every answer', async ({
  page,
}) => {
  const tab = await setUp(
    page,
    `const later = new Promise((resolve) => {
      said.addEventListener('message', ({ data }) => data === 'later' && resolve());
    });
    serveSiblingRealms(${PORT + 1}, async () => {
      said.postMessage('other ran');
      await later;
      return new Response('other');
    });
    const stop = serveSiblingRealms(${PORT}, async (request) => {
      stop();
      await request.text();
      await told;
      let left = 12;
      const body = new ReadableStream({
        pull: (controller) => {
          controller.enqueue(new TextEncoder().encode('.'));
          if (--left === 0) controller.close();
        },
      });
      return new Response(body);
    });`,
  );
  await bridge(page, PORT + 1);
  const other = ask(page, 'GET', undefined, PORT + 1);
  await expect.poll(() => ran(tab)).toEqual(['other ran']);
  await gate(page, 'hold', 'echo');
  const answer = ask(page, 'POST', ' a=1');
  await expect.poll(() => gate(page, 'came', 'echo')).toBeGreaterThanOrEqual(1);
  await tell(tab, 'answer');
  await expect.poll(() => gate(page, 'came', 'end')).toBe(1);
  const echoes = await gate(page, 'came', 'echo');
  await expect.poll(() => gate(page, 'came', 'echo')).toBeGreaterThan(echoes);
  await gate(page, 'releaseThrough', 'head');
  // 13 frames of half a second are ahead of the echo.
  await gate(page, 'releaseThrough', 'echo', 500);
  await gate(page, 'releaseAll');
  await tell(tab, 'later');
  expect(await Promise.all([answer, other])).toEqual([`200 ${'.'.repeat(12)}`, '200 other']);
});

// Its Worker lives and says nothing for 5 s while the page's clock runs: the ear is given up, and what is
// open on it hears no more. Its servers may live on, so nobody else would end it.
for (const [server, echoes] of [
  ['dead', 1],
  ['dead', 0],
  ['alive', 1],
  ['alive', 0],
] as const)
  test(`the ear is silent after ${echoes} echoes, the server is ${server}: every open request ends, the next is answered`, async ({
    page,
  }) => {
    test.setTimeout(40_000);
    const warnings: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('[rifty/net]')) warnings.push(message.text());
    });
    const tab = await setUp(page);
    await serve(
      tab,
      `serveSiblingRealms(${PORT + 1}, async () => {
        said.postMessage('other ran');
        await told;
        return new Response('other');
      });`,
      'other',
    );
    await bridge(page, PORT + 1);
    const other = ask(page, 'GET', undefined, PORT + 1);
    await expect.poll(() => ran(tab)).toEqual(['other ran']);
    await gate(page, 'hold', 'echo');
    const own = ask(page, 'POST', ' a=1');
    await expect.poll(() => gate(page, 'came', 'echo')).toBeGreaterThanOrEqual(2);
    if (server === 'dead') await kill(tab);
    if (echoes === 1) await gate(page, 'releaseThrough', 'echo');
    await expect.poll(() => warnings.length, { timeout: 20_000 }).toBe(1);
    expect(warnings[0]).toContain('silent for 5 s');
    expect(await Promise.all([own, other])).toEqual([
      expect.stringMatching(/^502 .*socket hang up/),
      expect.stringMatching(/^502 .*socket hang up/),
    ]);
    // The POST is not sent again.
    expect(await ran(tab)).toEqual(['other ran', 'ran']);
    await tell(tab, 'answer');
    expect(await ask(page, 'GET', undefined, PORT + 1)).toBe('200 other');
  });
