import {
  PREVIEW_CHILD_CLAIM,
  PREVIEW_OPENER_ASK,
  PREVIEW_PAGE_LEFT,
  PREVIEW_PAGE_LISTENS,
  PREVIEW_RETURN_ASK,
  type PreviewOpenerQuestion,
} from '@riftydev/io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPreviewInterceptor } from '../src/preview-bridge.ts';
import {
  SW_FRAME_VERSION,
  SW_PREVIEW_GOODBYE,
  SW_PREVIEW_READY,
  SW_ROUTING_VERSION,
  type SerializedRequest,
} from '../src/protocol.ts';
/**
 * How the SW finds the port of a page that shows no prefix (ADR-0690), over `createPreviewInterceptor`
 * with a scope of fake clients. The pages' side and the browser's client ids are proved in a browser:
 * `tests/browser-unit/preview-page-address.spec.ts`.
 */
import { memoryCaches } from './memory-caches.ts';

type Ask = PreviewOpenerQuestion & { readonly type: string; readonly token: string };
type Asked = (ask: Ask, port: MessagePort) => void;

interface FakeClient {
  readonly id: string;
  readonly type: 'window' | 'worker';
  readonly url: string;
  readonly frameType: 'top-level' | 'nested';
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

/** The program's answer names what reached it. */
function host(id = 'host', location?: string): FakeClient {
  return {
    id,
    type: 'window',
    url: 'http://x/',
    frameType: 'top-level',
    postMessage(message, transfer = []) {
      const { request } = message as { request: { port: number; url: string } };
      (transfer[0] as MessagePort).postMessage({
        status: location === undefined ? 200 : 302,
        statusText: '',
        headers: location === undefined ? {} : { location },
        body: new TextEncoder().encode(`${request.port} ${new URL(request.url).pathname}`),
      });
    },
  };
}

function page(
  id: string,
  url: string,
  asked: Asked = () => {},
  frameType: FakeClient['frameType'] = 'nested',
): FakeClient {
  return {
    id,
    type: 'window',
    url,
    frameType,
    postMessage(message, transfer = []) {
      expect([PREVIEW_OPENER_ASK, PREVIEW_RETURN_ASK]).toContain((message as Ask).type);
      asked(message as Ask, transfer[0] as MessagePort);
    },
  };
}

interface Navigation {
  readonly clientId?: string;
  readonly resultingClientId?: string;
  readonly mode?: RequestMode;
  readonly destination?: RequestDestination;
  readonly referrer?: string;
  readonly method?: string;
  readonly origin?: string | undefined;
  readonly referrerPolicy?: ReferrerPolicy;
  /** Chromium says it, Firefox does not (undefined). */
  readonly isHistoryNavigation?: boolean;
}

function install(
  clients: FakeClient[],
  registrationScope = 'http://x/',
  previewPrefix?: string,
  caches: CacheStorage = memoryCaches(),
) {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const work: Promise<unknown>[] = [];
  const waitUntil = (promise: Promise<unknown>): void => void work.push(promise);
  const scope = {
    caches,
    clients: {
      matchAll: async () => clients,
      get: async (id: string) => clients.find((client) => client.id === id),
    },
    location: { origin: 'http://x' },
    // Not its first run: the browser has the script active as it starts.
    registration: { scope: registrationScope, active: {} },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners[type] = [...(listeners[type] ?? []), listener];
    },
    removeEventListener: () => {},
  };
  const interceptor = createPreviewInterceptor(scope as unknown as ServiceWorkerGlobalScope, {
    previewPrefix,
  });
  const send = (data: unknown, source: FakeClient | undefined, ports: MessagePort[] = []): void => {
    for (const listener of listeners.message ?? []) listener({ data, source, ports, waitUntil });
  };
  const ready = (source: FakeClient, ports: number[], ownerToken?: string): void =>
    send(
      {
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
        ports,
        ownerToken,
      },
      source,
    );
  /** Undefined: the SW left the request alone. */
  const fetchEvent = (path: string, init: Navigation = {}): Promise<Response> | undefined => {
    const request = new Request(/^http:/.test(path) ? path : `http://x${path}`, {
      method: init.method ?? 'GET',
      headers: init.origin ? { origin: init.origin } : {},
    });
    for (const [key, value] of Object.entries({
      mode: init.mode ?? 'cors',
      destination: init.destination ?? '',
      referrer: init.referrer ?? '',
      referrerPolicy: init.referrerPolicy ?? '',
      isHistoryNavigation: init.isHistoryNavigation,
    }))
      Object.defineProperty(request, key, { value });
    let response: Promise<Response> | undefined;
    const event = {
      request,
      clientId: init.clientId ?? '',
      resultingClientId: init.resultingClientId ?? '',
      waitUntil,
      respondWith: (answer: Promise<Response>) => {
        response = answer;
      },
    };
    for (const listener of listeners.fetch ?? []) listener(event);
    return response;
  };
  const activate = async (): Promise<void> => {
    for (const listener of listeners.activate ?? []) listener({ waitUntil });
    await Promise.all(work);
  };
  return { send, ready, fetchEvent, activate, interceptor, idle: () => Promise.all(work) };
}

const yes: Asked = (_ask, port) => port.postMessage(true);
const no: Asked = (_ask, port) => port.postMessage(false);
/** A new frame or window: the browser gives its first navigation no client. */
const opened = (destination: RequestDestination = 'iframe'): Navigation => ({
  mode: 'navigate',
  destination,
  referrer: 'http://x/',
  resultingClientId: 'new',
});

let network: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('network'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a client the SW does not know (it restarted)', () => {
  it('is a page of the port its creation URL names, whatever its address is now', async () => {
    const shell = host();
    const sw = install([shell, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [5173]);
    const answer = await sw.fetchEvent('/api/x', { clientId: 'guest', referrer: 'http://x/p' });
    expect(await answer?.text()).toBe('5173 /api/x');
    expect(network).not.toHaveBeenCalled();
  });

  it('owns no bridge when its creation URL is a preview (ADR-0160)', async () => {
    vi.useFakeTimers();
    const taken = vi.fn();
    const guest = { ...page('guest', 'http://x/preview/5173/'), postMessage: taken };
    const sw = install([guest]);
    sw.ready(guest, [3000]);
    const answer = sw.fetchEvent('/preview/3000/', { mode: 'navigate', destination: 'document' });
    await vi.advanceTimersByTimeAsync(3_001);
    expect((await answer)?.status).toBe(503);
    expect(taken).not.toHaveBeenCalled();
    expect(sw.interceptor.isPreviewDocumentClient('guest', guest.url)).toBe(true);
    expect(sw.interceptor.isPreviewDocumentClient('host', 'http://x/')).toBe(false);
  });

  it('is the page it was when it was made at an address without the prefix', async () => {
    const shell = host();
    const taken = vi.fn();
    const inner = { ...page('new', 'http://x/inner'), postMessage: taken };
    const clients = [shell, page('guest', 'http://x/preview/5173/', yes), inner];
    const profile = memoryCaches();
    const before = install(clients, undefined, undefined, profile);
    before.ready(shell, [5173]);
    expect(await (await before.fetchEvent('/inner', opened()))?.text()).toBe('5173 /inner');
    await before.idle();

    const after = install(clients, undefined, undefined, profile);
    // The first events of the new run: no bridge for the page (ADR-0160), its requests to its port.
    after.ready(inner, [5173]);
    after.ready(shell, [5173]);
    const answer = after.fetchEvent('/api/x', { clientId: 'new', referrer: 'http://x/inner' });
    expect(await (await answer)?.text()).toBe('5173 /api/x');
    expect(taken).not.toHaveBeenCalled();
    expect(after.interceptor.isPreviewDocumentClient('new', inner.url)).toBe(true);
  });

  it('is not waited for as the owner when the browser lists it first (it has the focus)', async () => {
    const shell = host();
    const taken = vi.fn();
    const guest = { ...page('guest', 'http://x/preview/5173/'), postMessage: taken };
    const sw = install([guest, shell]);
    const answer = sw.fetchEvent('/word.js', { clientId: 'guest', referrer: 'http://x/main.js' });
    await vi.waitFor(() => expect(sw.interceptor.isPreviewDocumentClient('host')).toBe(false));
    sw.ready(shell, [5173]);
    expect(await (await answer)?.text()).toBe('5173 /word.js');
    expect(taken).not.toHaveBeenCalled();
  });

  it('has its port waited for while the host names its ports again, one by one', async () => {
    const shell = host();
    vi.useFakeTimers();
    const after = install([shell, page('guest', 'http://x/preview/5173/')]);
    after.ready(shell, [3000]);
    const answer = after.fetchEvent('/api/x', { clientId: 'guest', referrer: 'http://x/' });
    await vi.advanceTimersByTimeAsync(900);
    after.ready(shell, [5173]);
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    expect(await (await answer)?.text()).toBe('5173 /api/x');

    vi.useFakeTimers();
    const gone = after.fetchEvent('/preview/4000/', { mode: 'navigate', destination: 'iframe' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await gone)?.status).toBe(503);
  });

  it('is not waited for when it is a Worker of the host: it serves no port', async () => {
    const worker = { ...host('worker'), type: 'worker' as const };
    const after = install([host(), worker, page('guest', 'http://x/preview/5173/')]);
    vi.useFakeTimers();
    const answer = after.fetchEvent('/preview/5173/', { clientId: 'worker' });
    let status: number | undefined;
    void answer?.then((response) => {
      status = response.status;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe(503);
  });

  it('has its port waited for when it is gone and the host opens another', async () => {
    const shell = host();
    const clients = [shell, page('guest', 'http://x/preview/5173/')];
    const profile = memoryCaches();
    const before = install(clients, undefined, undefined, profile);
    before.ready(shell, [5173]);
    const load = { ...opened(), resultingClientId: 'guest' };
    await before.fetchEvent('/preview/5173/', load);
    await before.idle();
    clients.pop();
    const after = install(clients, undefined, undefined, profile);
    after.ready(shell, [5173]);
    vi.useFakeTimers();
    const answer = after.fetchEvent('/preview/3000/', { ...opened(), referrer: 'http://x/' });
    await vi.advanceTimersByTimeAsync(900);
    after.ready(shell, [3000]);
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    expect(await (await answer)?.text()).toBe('3000 /');
  });

  it('has its port waited for when another window of the host is listed first', async () => {
    const shell = host();
    const taken = vi.fn();
    const second = { ...host(), id: 'second', postMessage: taken };
    const sw = install([second, shell, page('guest', 'http://x/preview/5173/')]);
    vi.useFakeTimers();
    const answer = sw.fetchEvent('/api/x', { clientId: 'guest', referrer: 'http://x/' });
    await vi.advanceTimersByTimeAsync(900);
    sw.ready(shell, [5173]);
    await vi.advanceTimersByTimeAsync(3_000);
    vi.useRealTimers();
    expect(await (await answer)?.text()).toBe('5173 /api/x');
    expect(taken).not.toHaveBeenCalled();
  });

  it('is no owner of a port its first request names', async () => {
    const shell = host();
    const taken = vi.fn();
    const guest = { ...page('guest', 'http://x/preview/5173/'), postMessage: taken };
    const sw = install([shell, guest]);
    const answer = sw.fetchEvent('/preview/3000/api/x', { clientId: 'guest' });
    sw.ready(shell, [3000]);
    expect(await (await answer)?.text()).toBe('3000 /api/x');
    expect(taken).not.toHaveBeenCalled();
  });

  it('is kept when two pages load at once and the first is written slowly', async () => {
    const shell = host();
    const clients = [shell, page('guest', 'http://x/preview/5173/', yes)];
    const profile = memoryCaches();
    let written: (() => void) | undefined;
    const slow = {
      open: async (name: string) => {
        const store = await profile.open(name);
        const put = async (key: string, response: Response): Promise<void> => {
          if (!written)
            await new Promise<void>((resolve) => {
              written = resolve;
            });
          await store.put(key, response);
        };
        return { put, match: (key: string) => store.match(key) };
      },
    } as unknown as CacheStorage;
    const before = install(clients, undefined, undefined, slow);
    before.ready(shell, [5173]);
    await before.fetchEvent('/one', { ...opened(), resultingClientId: 'one' });
    await before.fetchEvent('/two', { ...opened(), resultingClientId: 'two' });
    await vi.waitFor(() => expect(written).toBeDefined());
    written?.();
    await before.idle();

    clients.push(page('one', 'http://x/one'), page('two', 'http://x/two'));
    const after = install(clients, undefined, undefined, profile);
    after.ready(shell, [5173]);
    for (const clientId of ['one', 'two'])
      expect(await (await after.fetchEvent('/api/x', { clientId }))?.text()).toBe('5173 /api/x');
  });

  it('is not waited for when it was silent before (JSON, a CSP without inline scripts)', async () => {
    const shell = host();
    const asked = vi.fn();
    const clients = [shell, page('guest', 'http://x/preview/5173/data.json', asked)];
    const profile = memoryCaches();
    const load = { ...opened(), resultingClientId: 'guest' };
    const before = install(clients, undefined, undefined, profile);
    before.ready(shell, [5173]);
    await before.fetchEvent('/preview/5173/data.json', load);
    await before.idle();
    const after = install(clients, undefined, undefined, profile);
    expect(await (await after.fetchEvent('/inner', opened()))?.text()).toBe('network');
    expect(asked).not.toHaveBeenCalled();

    // One that said it listens is asked in the next run too.
    after.send({ type: PREVIEW_PAGE_LISTENS }, clients[1]);
    await after.idle();
    const last = install(clients, undefined, undefined, profile);
    void last.fetchEvent('/inner', { ...opened(), resultingClientId: 'later' });
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  });

  it('is the host’s, and says so, when the browser refuses the storage', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refused = { open: () => Promise.reject(new Error('quota')) } as unknown as CacheStorage;
    const sw = install([page('inner', 'http://x/inner')], undefined, undefined, refused);
    expect(await (await sw.fetchEvent('/api/x', { clientId: 'inner' }))?.text()).toBe('network');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not known'), expect.any(Error));
  });

  it('a host page asks no program page', async () => {
    const asked = vi.fn(no);
    const sw = install([host(), page('guest', 'http://x/preview/5173/', asked)]);
    const answer = await sw.fetchEvent('/account', {
      mode: 'navigate',
      destination: 'document',
      clientId: 'host',
      referrer: 'http://x/',
    });
    expect(await answer?.text()).toBe('network');
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('while no page of a program is open', () => {
  it('the host’s requests pass the SW by, the first of each client too', async () => {
    const shell = host();
    const sw = install([shell]);
    await sw.activate();
    expect(sw.fetchEvent('/kernel-worker.js', { clientId: 'host' })).toBeUndefined();
    expect(sw.fetchEvent('/embed', opened())).toBeUndefined();

    sw.ready(shell, [5173]);
    await sw.fetchEvent('/preview/5173/', { ...opened(), resultingClientId: 'guest' });
    expect(await (await sw.fetchEvent('/x.js', { clientId: 'worker' }))?.text()).toBe('network');
  });

  it('a host page is known before its first request, which then passes by a program too', async () => {
    const shell = host();
    const sw = install([shell, page('guest', 'http://x/preview/5173/')]);
    await sw.activate();
    expect(sw.fetchEvent('/chat/completions', { clientId: 'host' })).toBeUndefined();
    expect(sw.fetchEvent('/worker.js', { clientId: 'host', resultingClientId: 'worker' })).toBe(
      undefined,
    );
    expect(sw.fetchEvent('/x.js', { clientId: 'worker' })).toBeUndefined();
  });

  it('is not said of a new SW whose pages the last one served', async () => {
    const shell = host();
    const profile = memoryCaches();
    const clients = [shell, page('guest', 'http://x/preview/5173/', yes)];
    const next = install(clients, undefined, undefined, profile);
    await next.idle();
    // The last SW still serves while the next one waits.
    const last = install(clients, undefined, undefined, profile);
    last.ready(shell, [5173]);
    await last.fetchEvent('/inner', opened());
    await last.idle();
    clients.splice(1, 1, page('new', 'http://x/inner'));

    await next.activate();
    next.ready(shell, [5173]);
    const answer = next.fetchEvent('/api/x', { clientId: 'new', referrer: 'http://x/inner' });
    expect(await (await answer)?.text()).toBe('5173 /api/x');
  });
});

describe('a navigation without a client', () => {
  it('of a frame the page made is served at that address', async () => {
    const shell = host();
    const asked = vi.fn(yes);
    const sw = install([shell, page('guest', 'http://x/preview/5173/', asked)]);
    sw.ready(shell, [5173]);
    expect(await (await sw.fetchEvent('/inner?q=1', opened()))?.text()).toBe('5173 /inner');
    expect(asked.mock.calls[0]?.[0]).toMatchObject({
      navigation: { url: 'http://x/inner?q=1', newWindow: false },
      nameless: null,
    });
  });

  it('knows a page by the host’s own prefix (ADR-0409)', async () => {
    const shell = host();
    const guest = page('guest', 'http://x/sandbox/p/5173/', yes);
    const sw = install([shell, guest], 'http://x/', '/sandbox/p/');
    sw.ready(shell, [5173]);
    expect(await (await sw.fetchEvent('/inner', opened()))?.text()).toBe('5173 /inner');
  });

  it('of a window the page opened is served there, its redirect too', async () => {
    const shell = host('host', '/done');
    const asked = vi.fn(yes);
    const sw = install([shell, page('guest', 'http://x/preview/5173/', asked)]);
    sw.ready(shell, [5173]);
    expect(await (await sw.fetchEvent('/login', opened('document')))?.text()).toBe('5173 /login');
    expect(await (await sw.fetchEvent('/done', opened('document')))?.text()).toBe('5173 /done');
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('goes to the page that said yes, not to another port', async () => {
    const shell = host();
    const sw = install([
      shell,
      page('one', 'http://x/preview/3000/', no),
      page('two', 'http://x/preview/5173/', yes),
    ]);
    sw.ready(shell, [3000, 5173]);
    expect(await (await sw.fetchEvent('/inner', opened()))?.text()).toBe('5173 /inner');
  });

  it('is the host’s when every page says no, or there is none', async () => {
    for (const pages of [[page('guest', 'http://x/preview/5173/', no)], []]) {
      const answer = await install([host(), ...pages]).fetchEvent('/inner', opened());
      expect(await answer?.text()).toBe('network');
    }
  });

  it('is asked about without a referrer (`noreferrer`), and passes the SW by from another site', async () => {
    const shell = host();
    const sw = install([shell, page('guest', 'http://x/preview/5173/', yes)]);
    sw.ready(shell, [5173]);
    for (const destination of ['document', 'iframe'] as const) {
      const init = { ...opened(destination), resultingClientId: destination, referrer: '' };
      expect(await (await sw.fetchEvent('/inner', init))?.text()).toBe('5173 /inner');
    }
    const referrer = 'https://elsewhere.example/';
    expect(sw.fetchEvent('/', { ...opened('document'), referrer })).toBeUndefined();
  });

  it('waits 3 s for a hung page, says so, and does not wait for it again until it answers', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ports: MessagePort[] = [];
    const hung = page('hung', 'http://x/preview/5173/', (_ask, port) => ports.push(port));
    const sw = install([host(), hung]);
    let answered = false;
    const first = sw.fetchEvent('/inner', { ...opened(), resultingClientId: 'a' });
    first?.then(() => {
      answered = true;
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await first)?.text()).toBe('network');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('http://x/inner goes to the host'));

    const second = await sw.fetchEvent('/inner', { ...opened(), resultingClientId: 'b' });
    expect(await second?.text()).toBe('network');
    expect(ports).toHaveLength(1);

    vi.useRealTimers();
    ports[0]?.postMessage(true);
    let frame = 0;
    await vi.waitFor(async () => {
      void sw.fetchEvent('/inner', { ...opened(), resultingClientId: `later-${frame++}` });
      await Promise.resolve();
      expect(ports.length).toBeGreaterThan(1);
    });
  });

  it('does not wait for a page that never said it listens (JSON, a CSP without inline scripts)', async () => {
    const shell = host();
    const asked = vi.fn();
    const guest = page('guest', 'http://x/preview/5173/data.json', asked);
    const sw = install([shell, guest]);
    sw.ready(shell, [5173]);
    await sw.fetchEvent('/preview/5173/data.json', {
      mode: 'navigate',
      destination: 'iframe',
      resultingClientId: 'guest',
    });
    expect(await (await sw.fetchEvent('/inner', opened()))?.text()).toBe('network');
    expect(asked).not.toHaveBeenCalled();

    sw.send({ type: PREVIEW_PAGE_LISTENS }, guest);
    void sw.fetchEvent('/inner', { ...opened(), resultingClientId: 'later' });
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  });
});

describe('back from another site to a page that left', () => {
  /** Its frame's history: the page at `/`, then `pushState`. */
  const entries = [
    { url: 'http://x/', key: 'first' },
    { url: 'http://x/route', key: 'second' },
  ];
  /** The page went elsewhere from `/route`, where `pushState` had put it. */
  const left = async (profile = memoryCaches(), others: FakeClient[] = []) => {
    const shell = host();
    const guest = page('guest', 'http://x/preview/5173/');
    const clients = [shell, guest, ...others];
    const sw = install(clients, undefined, undefined, profile);
    sw.ready(shell, [5173]);
    sw.send({ type: PREVIEW_PAGE_LEFT, entries }, guest);
    clients.splice(1, 1);
    await sw.idle();
    return { sw, shell, clients };
  };
  // Chromium names the other site's document, which `clients` does not give.
  const back = { ...opened(), clientId: 'elsewhere' };
  const at = async (sw: ReturnType<typeof install>, init: Navigation = back) =>
    (await sw.fetchEvent('/route', init))?.text();

  it('is of its port, after a SW restart too', async () => {
    const profile = memoryCaches();
    const { sw, shell, clients } = await left(profile);
    expect(await at(sw)).toBe('5173 /route');
    const after = install(clients, undefined, undefined, profile);
    // The host names its ports one by one.
    after.ready(shell, [3000]);
    vi.useFakeTimers();
    const answer = at(after);
    await vi.advanceTimersByTimeAsync(900);
    after.ready(shell, [5173]);
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    expect(await answer).toBe('5173 /route');
  });

  it('is the host’s at another address, in a tab, or half an hour later', async () => {
    const { sw } = await left();
    expect(await (await sw.fetchEvent('/embed', opened()))?.text()).toBe('network');
    expect(await at(sw, { ...opened('document'), resultingClientId: 'tab' })).toBe('network');
    vi.useFakeTimers({ now: Date.now() + 31 * 60_000, toFake: ['Date'] });
    expect(await at(sw, { ...opened(), resultingClientId: 'late' })).toBe('network');
  });

  it('is of the live page that says yes, whatever the record names', async () => {
    const { sw, shell } = await left(undefined, [page('two', 'http://x/preview/3000/', yes)]);
    sw.ready(shell, [3000, 5173]);
    expect(await at(sw)).toBe('3000 /route');
  });

  it('is the host’s once a page of its frame is back, a page of another frame changes nothing', async () => {
    const again = page('again', 'http://x/preview/5173/', no);
    const { sw } = await left(undefined, [again]);
    sw.send({ type: PREVIEW_PAGE_LISTENS, entries: [{ url: 'http://x/', key: 'other' }] }, again);
    await sw.idle();
    expect(await at(sw)).toBe('5173 /route');
    sw.send({ type: PREVIEW_PAGE_LISTENS, entries: entries.slice(0, 1) }, again);
    await sw.idle();
    const next = { ...back, clientId: 'elsewhere too', resultingClientId: 'next' };
    expect(await at(sw, next)).toBe('network');
  });

  it('is forgotten when the page that is back is what started the SW', async () => {
    const profile = memoryCaches();
    const again = page('again', 'http://x/preview/5173/', no);
    const { clients } = await left(profile, [again]);
    const after = install(clients, undefined, undefined, profile);
    after.send({ type: PREVIEW_PAGE_LISTENS, entries }, again);
    await after.idle();
    expect(await at(after)).toBe('network');
  });

  it('is of its port when the server closed it and opened it again', async () => {
    const { sw, shell } = await left();
    const versions = { frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION };
    sw.send({ type: SW_PREVIEW_GOODBYE, ports: [5173], ...versions }, shell);
    sw.ready(shell, [5173]);
    expect(await at(sw)).toBe('5173 /route');
  });

  it('is of its port when its leaving is what started the SW', async () => {
    const shell = host();
    const profile = memoryCaches();
    const second = page('second', 'http://x/route');
    const clients = [shell, page('first', 'http://x/preview/5173/'), second];
    const before = install(clients, undefined, undefined, profile);
    before.ready(shell, [5173]);
    const link = { ...opened(), clientId: 'first', resultingClientId: 'second' };
    expect(await (await before.fetchEvent('/route', link))?.text()).toBe('5173 /route');
    before.send({ type: PREVIEW_PAGE_LISTENS, entries }, second);
    await before.idle();
    // `clients` no longer lists a page that is leaving.
    clients.splice(1);
    const after = install(clients, undefined, undefined, profile);
    after.send({ type: PREVIEW_PAGE_LEFT, entries }, second);
    after.ready(shell, [5173]);
    await after.idle();
    expect(await at(after)).toBe('5173 /route');
  });

  it('is of its port after 300 other pages', async () => {
    const { sw } = await left();
    vi.useFakeTimers({ now: Date.now() + 120_000, toFake: ['Date'] });
    for (let i = 0; i < 300; i++)
      await sw.fetchEvent('/preview/5173/', { ...opened(), resultingClientId: `gone-${i}` });
    await sw.idle();
    expect(await at(sw)).toBe('5173 /route');
  });

  it('is of the page that left last where two had the address', async () => {
    const other = page('other', 'http://x/preview/3000/');
    const { sw, shell } = await left(undefined, [other]);
    sw.ready(shell, [3000, 5173]);
    sw.send({ type: PREVIEW_PAGE_LEFT, entries: [{ url: 'http://x/route', key: 'o' }] }, other);
    await sw.idle();
    expect(await at(sw)).toBe('3000 /route');
  });

  it('is no other navigation, where the browser says which one goes back', async () => {
    const { sw } = await left();
    expect(await at(sw, { ...opened(), isHistoryNavigation: false })).toBe('network');
    const again = { ...back, isHistoryNavigation: true, resultingClientId: 'next' };
    expect(await at(sw, again)).toBe('5173 /route');
  });
});

describe('back in a frame that went from one port to another', () => {
  /** 5173 at `/` and `/route`, then 3000 at `/route`, whose page `goes` to an entry. */
  const history = (...own: boolean[]) =>
    ['/', '/route', '/route'].slice(0, own.length).map((path, i) => ({
      url: `http://x${path}`,
      key: `${i}`,
      own: own[i],
    }));
  const crossed = async (goes: Asked, profile = memoryCaches()) => {
    const shell = host();
    const second = page('second', 'http://x/preview/3000/route', goes);
    const clients = [shell, page('first', 'http://x/preview/5173/'), second];
    const sw = install(clients, undefined, undefined, profile);
    sw.ready(shell, [5173, 3000]);
    sw.send({ type: PREVIEW_PAGE_LEFT, entries: history(true, true) }, clients[1]);
    clients.splice(1, 1);
    sw.send({ type: PREVIEW_PAGE_LISTENS, entries: history(false, false, true) }, second);
    await sw.idle();
    return { sw, shell, clients };
  };
  const back = { ...opened(), clientId: 'second', isHistoryNavigation: true };
  const to =
    (key?: string): Asked =>
    (ask, port) => {
      expect(ask.type).toBe(PREVIEW_RETURN_ASK);
      port.postMessage(key);
    };

  it('asks the port of the entry it goes to, after a SW restart too', async () => {
    const profile = memoryCaches();
    const { sw, shell, clients } = await crossed(to('1'), profile);
    expect(await (await sw.fetchEvent('/route', back))?.text()).toBe('5173 /route');
    expect(await (await sw.fetchEvent('/x', { clientId: 'new' }))?.text()).toBe('5173 /x');
    const after = install(clients, undefined, undefined, profile);
    after.ready(shell, [5173, 3000]);
    await after.activate();
    expect(await (await after.fetchEvent('/route', back))?.text()).toBe('5173 /route');
    // The navigation itself is what starts the SW.
    for (const referrer of ['', 'http://x/preview/3000/']) {
      const started = install(clients, undefined, undefined, profile);
      started.ready(shell, [5173, 3000]);
      const answer = await started.fetchEvent('/route', { ...back, referrer });
      expect(await answer?.text(), referrer).toBe('5173 /route');
    }
  });

  it('asks it whatever other tabs have in their histories', async () => {
    const { sw, clients } = await crossed(to('1'));
    const busy = page('busy', 'http://x/preview/3000/');
    clients.push(busy);
    for (let i = 0; i < 30; i++) {
      const entries = Array.from({ length: 50 }, (_, j) => ({
        url: `http://x/${j}`,
        key: `busy ${i} ${j}`,
        own: true,
      }));
      sw.send({ type: PREVIEW_PAGE_LEFT, entries }, busy);
      sw.send({ type: PREVIEW_PAGE_LISTENS, entries }, busy);
    }
    await sw.idle();
    expect(await (await sw.fetchEvent('/route', back))?.text()).toBe('5173 /route');
  });

  it('asks the port of the page before one without the script', async () => {
    const shell = host();
    const first = page('first', 'http://x/preview/5173/', to('1'));
    const clients = [shell, first];
    const sw = install(clients);
    sw.ready(shell, [5173, 3000]);
    sw.send({ type: PREVIEW_PAGE_LISTENS, entries: history(true) }, first);
    sw.send({ type: PREVIEW_PAGE_LEFT, entries: history(true) }, first);
    const data = { ...opened(), clientId: 'first', resultingClientId: 'data' };
    expect(await (await sw.fetchEvent('/preview/3000/data', data))?.text()).toBe('3000 /data');
    clients[1] = page('data', 'http://x/preview/3000/data');
    const again = { ...back, clientId: 'data', resultingClientId: 'again' };
    expect(await (await sw.fetchEvent('/', again))?.text()).toBe('5173 /');
  });

  it('asks the last port at an address of both, back from another site', async () => {
    const { sw, clients } = await crossed(to('1'));
    sw.send({ type: PREVIEW_PAGE_LEFT, entries: history(false, false, true) }, clients.at(-1));
    clients.pop();
    await sw.idle();
    const { isHistoryNavigation } = back;
    const from = { ...opened(), clientId: 'elsewhere', isHistoryNavigation };
    expect(await (await sw.fetchEvent('/route', from))?.text()).toBe('3000 /route');
    expect(await (await sw.fetchEvent('/', { ...from, resultingClientId: 'x' }))?.text()).toBe(
      '5173 /',
    );
  });

  it('stays at the port for an entry of its own, or one nobody named', async () => {
    for (const key of ['2', 'unknown', undefined]) {
      const { sw } = await crossed(to(key));
      expect(await (await sw.fetchEvent('/route', back))?.text()).toBe('3000 /route');
    }
  });

  it('asks nothing for any other navigation', async () => {
    const { sw } = await crossed(() => expect.unreachable());
    for (const isHistoryNavigation of [false, undefined])
      expect(await (await sw.fetchEvent('/route', { ...back, isHistoryNavigation }))?.text()).toBe(
        '3000 /route',
      );
  });

  it('waits no more than 3 s for a page that hangs', async () => {
    const { sw } = await crossed(() => {});
    vi.useFakeTimers();
    const answer = sw.fetchEvent('/route', back);
    await vi.advanceTimersByTimeAsync(3_000);
    vi.useRealTimers();
    expect(await (await answer)?.text()).toBe('3000 /route');
  });
});

describe('a document without an address (`about:srcdoc`)', () => {
  const claim = (sw: ReturnType<typeof install>, source: FakeClient, token: string): void =>
    sw.send({ type: PREVIEW_CHILD_CLAIM, token, port: 3000 }, source, [new MessageChannel().port2]);

  it('is of the page whose token it names, whatever port the message states', async () => {
    const shell = host();
    const child = page('child', 'about:srcdoc');
    const guest = page('guest', 'http://x/preview/5173/', (ask, port) => {
      expect(ask).toMatchObject({ navigation: null, nameless: 'about:srcdoc' });
      claim(sw, child, ask.token);
      port.postMessage(false);
    });
    const sw = install([shell, guest, child]);
    sw.ready(shell, [5173, 3000]);
    const answer = await sw.fetchEvent('/api/x', { clientId: 'child' });
    expect(await answer?.text()).toBe('5173 /api/x');
  });

  it('is named by its address, a blank one too: Firefox gives it a `controller`', async () => {
    const shell = host();
    const child = page('child', 'about:blank');
    const guest = page('guest', 'http://x/preview/5173/', (ask, port) => {
      if (ask.nameless === 'about:blank') claim(sw, child, ask.token);
      port.postMessage(false);
    });
    const sw = install([shell, guest, child]);
    sw.ready(shell, [5173]);
    const answer = await sw.fetchEvent('/api/x', { clientId: 'child' });
    expect(await answer?.text()).toBe('5173 /api/x');
  });

  it('is the host’s when it names no token of ours, and an addressed client claims nothing', async () => {
    const shell = host();
    const child = page('child', 'about:srcdoc');
    const guest = page('guest', 'http://x/preview/5173/', (ask, port) => {
      claim(sw, child, 'forged');
      claim(sw, shell, ask.token);
      port.postMessage(false);
    });
    const sw = install([shell, guest, child]);
    sw.ready(shell, [5173]);
    const answer = await sw.fetchEvent('/api/x', { clientId: 'child' });
    expect(await answer?.text()).toBe('network');
    expect(sw.fetchEvent('/api/x', { clientId: 'host' })).toBeUndefined();
  });
});

describe('a request of the program at 5173 to another loopback port', () => {
  const byGuest = { clientId: 'guest' };
  const tabs = (shell = host()) => {
    const other = host('other');
    const sw = install([shell, other, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [5173, 3000]);
    sw.ready(other, [3000]);
    return sw;
  };

  it("is its project's, whoever else listens there", async () => {
    const answer = await tabs().fetchEvent('http://localhost:3000/api', byGuest);
    expect(await answer?.text()).toBe('3000 /api');
  });

  it('goes where it went if another project or another tab alone listens there', async () => {
    const shell = host();
    const other = host('other');
    const sw = install([shell, other, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [5173], 'left');
    sw.ready(shell, [3000], 'right');
    sw.ready(other, [3001]);
    for (const port of [3000, 3001]) {
      const answer = await sw.fetchEvent(`http://localhost:${port}/api`, byGuest);
      expect(await answer?.text()).toBe('network');
    }
  });

  it.each(['closed', "another tab's too"])(
    "fails where the page's own port is %s: whose page it is, nobody says",
    async (own) => {
      const shell = host();
      const other = host('other');
      const sw = install([shell, other, page('guest', 'http://x/preview/5173/')]);
      sw.ready(shell, [5173, 3000]);
      if (own === 'closed')
        sw.send(
          {
            type: SW_PREVIEW_GOODBYE,
            frameVersion: SW_FRAME_VERSION,
            routingVersion: SW_ROUTING_VERSION,
            ports: [5173],
          },
          shell,
        );
      else sw.ready(other, [5173]);
      const answer = await sw.fetchEvent('http://localhost:3000/api', byGuest);
      expect(answer?.type).toBe('error');
    },
  );

  it("is the browser's own where no window names the port: the service worker leaves it alone", async () => {
    const sw = tabs();
    // For its first two seconds it does not know yet.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    expect(sw.fetchEvent('http://localhost:3999/api', byGuest)).toBeUndefined();
  });

  it('fails as a connection does where the server ends it without an answer', async () => {
    const shell: FakeClient = {
      ...host(),
      postMessage: (_, [port] = []) =>
        (port as MessagePort).postMessage({
          status: 502,
          statusText: '',
          headers: {},
          body: new TextEncoder().encode('socket hang up'),
          transportError: 'bridge',
        }),
    };
    const answer = await tabs(shell).fetchEvent('http://localhost:3000/api', byGuest);
    expect(answer?.type).toBe('error');
  });
});

describe('a redirect to `http://localhost:3000/x` by the program at 5173', () => {
  const byGuest = { clientId: 'guest', referrer: 'http://x/preview/5173/' };
  const location = async (answer: Promise<Response> | undefined) =>
    (await answer)?.headers.get('location');

  it('leads to that port in the preview once its own host names it', async () => {
    const shell = host('host', 'http://localhost:3000/x');
    const sw = install([shell, page('guest', 'http://x/live/5173/')], undefined, '/live/');
    sw.ready(shell, [5173]);
    const waits = vi.spyOn(globalThis, 'setTimeout');
    const answer = location(sw.fetchEvent('/api', byGuest));
    // A SW that has just restarted asks again until the port is named.
    await vi.waitFor(() => expect(waits).toHaveBeenCalledWith(expect.any(Function), 50));
    sw.ready(shell, [3000]);
    expect(await answer).toBe('http://x/live/3000/x');
  });

  it('is left as it is when only a project of another tab listens there', async () => {
    const shell = host('host', 'http://localhost:3000/x');
    const other = host('other');
    const sw = install([shell, other, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [5173]);
    sw.ready(other, [3000]);
    expect(await location(sw.fetchEvent('/api', byGuest))).toBe('http://localhost:3000/x');
  });

  it('keeps the form of address the request had when it leads to its own port', async () => {
    const shell = host('host', '/login');
    const sw = install([shell, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [5173]);
    expect(await location(sw.fetchEvent('/api', byGuest))).toBe('http://x/login');
    expect(await location(sw.fetchEvent('/preview/5173/', { clientId: 'host' }))).toBe(
      'http://x/preview/5173/login',
    );
  });

  it('leads there when another tab listens on that port too', async () => {
    const shell = host('host', 'http://localhost:3000/x');
    const other = host('other');
    const sw = install([shell, other, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [5173]);
    sw.ready(shell, [3000]);
    sw.ready(other, [3000]);
    expect(await location(sw.fetchEvent('/api', byGuest))).toBe('http://x/preview/3000/x');
  });

  it('is left as it is when another project of the same page listens there', async () => {
    const shell = host('host', 'http://localhost:3000/x');
    const sw = install([shell, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [5173], 'left');
    sw.ready(shell, [3000], 'right');
    expect(await location(sw.fetchEvent('/api', byGuest))).toBe('http://localhost:3000/x');
    sw.ready(shell, [3000], 'left');
    expect(await location(sw.fetchEvent('/api', byGuest))).toBe('http://x/preview/3000/x');
  });

  it.each([
    // A tab and a page whose CSP blocks the script cannot take a prefix off.
    ['http://x/', '/login', '/login'],
    ['http://x/', 'http://localhost:5173/login', 'http://x/login'],
    // Out of the scope the next page would leave the SW.
    ['http://x/preview/', '/login', 'http://x/preview/5173/login'],
    ['http://x/preview/', 'http://localhost:5173/login', 'http://x/preview/5173/login'],
  ])(
    'gives a navigation in the scope %s no prefix it can do without: %s',
    async (scope, sent, led) => {
      const shell = host('host', sent);
      const sw = install([shell], scope);
      sw.ready(shell, [5173]);
      for (const destination of ['document', 'iframe'] as const)
        expect(await location(sw.fetchEvent('/preview/5173/', opened(destination)))).toBe(led);
    },
  );

  it('adds no second prefix to a path that has one, unless the path is of its own port', async () => {
    const led = async (sent: string, path: string, init: Navigation): Promise<unknown> => {
      const shell = host('host', sent);
      const sw = install([shell, page('guest', 'http://x/preview/5173/')]);
      sw.ready(shell, [5173]);
      return location(sw.fetchEvent(path, init));
    };
    expect(await led('/preview/3000/x', '/preview/5173/', { clientId: 'host' })).toBe(
      '/preview/3000/x',
    );
    expect(await led('/preview/3000/x', '/api', byGuest)).toBe('http://x/preview/3000/x');
    // On localhost 5173 is asked for it, whoever listens on 3000.
    for (const [path, init] of [
      ['/api', byGuest],
      ['/preview/5173/', opened()],
    ] as const)
      expect(await led('http://localhost:5173/preview/3000/x', path, init)).toBe(
        'http://x/preview/5173/preview/3000/x',
      );
  });
});

describe('a redirect to `https:` by the program at 5173', () => {
  const location = async (path: string, tls: boolean) => {
    const asked: string[] = [];
    const shell: FakeClient = {
      ...host(),
      postMessage(message, transfer = []) {
        const { url } = (message as { request: { url: string } }).request;
        asked.push(url);
        const [status, headers] = !url.startsWith('https:')
          ? [302, { location: 'https://localhost:3000/x' }]
          : [tls ? 204 : 502, {}];
        (transfer[0] as MessagePort).postMessage({ status, statusText: '', headers, body: null });
      },
    };
    const sw = install([shell]);
    sw.ready(shell, [3000, 5173]);
    const answer = await sw.fetchEvent(path, { clientId: 'host' });
    return [answer?.headers.get('location'), ...asked];
  };
  const link = `/preview/5173/?rifty-localhost=${encodeURIComponent('https://localhost:3000/x')}`;

  it('leads to that port in the preview where the server there has TLS, as in a browser', async () => {
    const [sent, question] = ['http://localhost:5173/a', 'https://localhost:3000/'];
    const into = 'http://x/preview/3000/x';
    expect(await location('/preview/5173/a', true)).toEqual([into, sent, question]);
    expect(await location(link, true)).toEqual([into, question]);
    const left = 'https://localhost:3000/x';
    expect(await location('/preview/5173/a', false)).toEqual([left, sent, question]);
    expect(await location(link, false)).toEqual([left, question]);
  });
});

describe('the mark a page takes its prefix off by', () => {
  const marks = async (scope: string, destination: RequestDestination): Promise<string | null> => {
    const shell = host();
    const sw = install([shell], scope);
    sw.ready(shell, [5173]);
    const answer = await sw.fetchEvent('/preview/5173/', { mode: 'navigate', destination });
    return answer?.headers.get('server-timing') ?? null;
  };

  it('is on a frame’s document, not on a tab’s, and not under a scope narrower than the origin', async () => {
    expect(await marks('http://x/', 'iframe')).toBe('rifty-preview-address-v1');
    expect(await marks('http://x/', 'document')).toBeNull();
    expect(await marks('http://x/preview/', 'iframe')).toBeNull();
  });
});

it('keeps every live page past 256 others', async () => {
  const shell = host();
  const guest = page('guest', 'about:srcdoc');
  const sw = install([shell, guest]);
  sw.ready(shell, [5173]);
  const load = (resultingClientId: string): Promise<Response> | undefined =>
    sw.fetchEvent('/preview/5173/', { mode: 'navigate', destination: 'iframe', resultingClientId });
  await load('guest');
  vi.useFakeTimers({ now: Date.now() + 120_000, toFake: ['Date'] });
  for (let i = 0; i < 300; i++) await load(`gone-${i}`);
  expect(await (await sw.fetchEvent('/api/x', { clientId: 'guest' }))?.text()).toBe('5173 /api/x');
  expect(sw.interceptor.isPreviewDocumentClient('guest')).toBe(true);
});

describe('whose request it is', () => {
  /** What the page that dispatches is told, for each request in turn; the program answers with `location`. */
  function told(clients: FakeClient[], location?: string, url = 'http://x/') {
    const from: (number | undefined)[] = [];
    const shell = { ...host('host', location), url };
    const sw = install([
      {
        ...shell,
        postMessage(message, transfer) {
          from.push((message as { request: SerializedRequest }).request.browser?.from);
          shell.postMessage(message, transfer);
        },
      },
      ...clients,
    ]);
    sw.ready(shell, [4000, 5173]);
    return { sw, from };
  }

  it.each([
    ['another site’s page', 'http://else/', undefined],
    ['a typed address', '', undefined],
    ['the host’s frame', 'http://x/', undefined],
    ['a page of another port', 'http://x/preview/4000/a', 4000],
    ['a page of the same port', 'http://x/preview/5173/a', 5173],
  ])('stays so over a redirect of the program: %s', async (_, referrer, port) => {
    const { sw, from } = told([page('guest', 'http://x/preview/4000/', no)], '/b');
    const navigation = { ...opened(), referrer };
    await sw.fetchEvent('/preview/5173/a', navigation);
    await sw.fetchEvent('/b', navigation);
    await sw.fetchEvent('/preview/5173/c', navigation);
    expect(from).toEqual([port, port, port]);
    // The document that came of it asks for itself.
    await sw.fetchEvent('/api', { clientId: 'new', referrer: 'http://x/c' });
    expect(from[3]).toBe(5173);
  });

  it('takes no `same-origin` cookies once another port led it on, to its own one too', async () => {
    const leads: Record<string, string> = {
      '5173 /go': 'http://localhost:4000/back',
      '4000 /back': 'http://localhost:5173/on',
      '5173 /on': '/echo',
    };
    const credentials: unknown[] = [];
    const shell: FakeClient = {
      ...host(),
      postMessage(message, transfer) {
        const { port, url, browser } = (message as { request: SerializedRequest }).request;
        const { pathname } = new URL(url);
        credentials.push([port, pathname, browser?.credentials]);
        host('host', leads[`${port} ${pathname}`]).postMessage(message, transfer);
      },
    };
    const sw = install([shell, page('guest', 'http://x/preview/5173/')]);
    sw.ready(shell, [4000, 5173]);
    const asks = { clientId: 'guest', referrer: 'http://x/preview/5173/' };
    let next: string | null = '/go';
    while (next) {
      const answer: Response | undefined = await sw.fetchEvent(next, asks);
      next = answer?.headers.get('location')?.slice('http://x'.length) ?? null;
    }
    await sw.fetchEvent('/echo', asks);
    expect(credentials).toEqual([
      [5173, '/go', 'same-origin'],
      [4000, '/back', 'same-origin'],
      [5173, '/on', 'omit'],
      [5173, '/echo', 'omit'],
      [5173, '/echo', 'same-origin'],
    ]);
  });

  const at =
    (address: string): Asked =>
    (ask, port) =>
      port.postMessage(ask.at === `http://x${address}`);
  const post = { ...opened(), method: 'POST' };

  it('is that of the program’s page at the referrer, never of the page a navigation replaces', async () => {
    const { sw, from } = told([page('guest', 'http://x/preview/4000/', at('/form'))]);
    const over = { ...post, clientId: 'guest' };
    for (const referrer of ['http://x/form', 'http://x/else', 'http://x/', 'http://else/form', ''])
      await sw.fetchEvent('/preview/5173/a', { ...over, referrer });
    expect(from).toEqual([4000, undefined, undefined, undefined, undefined]);
  });

  it('is a form’s of the program, a link or a frame the host’s, where both are at one address', async () => {
    const { sw, from } = told([page('guest', 'http://x/preview/5173/', at('/'))]);
    const referrer = 'http://x/';
    await sw.fetchEvent('/preview/5173/a', { ...post, referrer });
    await sw.fetchEvent('/preview/5173/a', { ...opened(), referrer });
    expect(from).toEqual([5173, undefined]);
  });

  it('is nobody’s when it may have come back through another site: `Origin` is `null`, or a link names no more than `/`', async () => {
    const pages = ['/', '/form'].map((path) => page(path, 'http://x/preview/4000/', at(path)));
    for (const [referrer, method, origin, port] of [
      ['http://x/', 'POST', 'null', undefined],
      ['http://x/form', 'POST', 'null', undefined],
      ['http://x/preview/4000/', 'POST', 'null', undefined],
      ['http://x/', 'POST', 'http://x', 4000],
      ['http://x/form', 'GET', undefined, 4000],
      ['http://x/preview/4000/', 'GET', undefined, 4000],
    ] as const) {
      const { sw, from } = told(pages);
      await sw.fetchEvent('/preview/5173/a', { ...opened(), referrer, method, origin });
      expect(from, `${method} ${referrer} ${origin}`).toEqual([port]);
    }
    // The host is elsewhere: the referrer alone. Under these policies any page of any port names it.
    const { sw, from } = told(pages, undefined, 'http://x/editor');
    await sw.fetchEvent('/preview/5173/a', opened());
    for (const referrerPolicy of ['origin', 'strict-origin'] as const)
      await sw.fetchEvent('/preview/5173/a', { ...post, referrerPolicy });
    expect(from).toEqual([undefined, undefined, undefined]);
  });

  it('is that of the frame’s own page, else of the server’s, where two programs are at one address', async () => {
    for (const ports of [
      [4000, 5173],
      [5173, 4000],
    ]) {
      const { sw, from } = told(
        ports.map((port) => page(`at ${port}`, `http://x/preview/${port}/`, at('/form'))),
      );
      const form = { ...post, referrer: 'http://x/form' };
      await sw.fetchEvent('/preview/5173/a', form);
      await sw.fetchEvent('/preview/5173/a', { ...form, clientId: 'at 4000' });
      expect(from).toEqual([5173, 4000]);
    }
  });

  it('is that of a page whose CSP stops its script, by the address it came with, also beside another program', async () => {
    const speaks = page('speaks', 'http://x/preview/5173/', at('/form'));
    for (const others of [[], [speaks]]) {
      const { sw, from } = told([page('new', 'http://x/form'), ...others]);
      await sw.fetchEvent('/preview/4000/form', { ...opened(), referrer: '' });
      const next = { ...post, referrer: 'http://x/form' };
      await sw.fetchEvent('/a', { ...next, clientId: 'new', resultingClientId: 'next' });
      expect(from).toEqual([undefined, 4000]);
    }
  });

  it('is nobody’s when no page says so in half a second', async () => {
    const { sw, from } = told([page('stuck', 'http://x/preview/4000/')]);
    vi.useFakeTimers();
    const form = { ...post, referrer: 'http://x/form' };
    const answer = sw.fetchEvent('/preview/5173/a', form);
    await vi.advanceTimersByTimeAsync(500);
    await answer;
    // Asked once.
    await sw.fetchEvent('/preview/5173/a', form);
    expect(from).toEqual([undefined, undefined]);
  });

  it('is the host’s when the host says it is a program’s', async () => {
    const { sw, from } = told([page('guest', 'http://x/preview/5173/', no)]);
    for (const clientId of ['host', 'host', 'guest'])
      await sw.fetchEvent('/preview/5173/a', { clientId, referrer: 'http://x/preview/5173/b' });
    expect(from).toEqual([undefined, undefined, 5173]);
  });
});
