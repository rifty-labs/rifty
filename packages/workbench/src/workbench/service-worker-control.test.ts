import { getEventListeners } from 'node:events';
import {
  SW_CLAIM,
  SW_FRAME_VERSION,
  SW_PING,
  SW_PONG,
  SW_ROUTING_VERSION,
  getSwTransportErrorToken,
} from '@riftydev/service-worker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ServiceWorkerControlAbortedError,
  type ServiceWorkerControlContainer,
  type ServiceWorkerControlWorker,
  awaitServiceWorkerReplacement,
  proveRiftyServiceWorkerControl,
} from './service-worker-control.ts';

class Worker implements ServiceWorkerControlWorker {
  readonly messages: unknown[] = [];
  readonly transfers: Transferable[][] = [];

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.messages.push(message);
    this.transfers.push(transfer);
  }
}

class Container implements ServiceWorkerControlContainer {
  controller: ServiceWorkerControlWorker | null = null;
  readonly #listeners = new Map<'controllerchange' | 'message', Set<EventListener>>();

  addEventListener(type: 'controllerchange' | 'message', listener: EventListener): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: 'controllerchange' | 'message', listener: EventListener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  emit(type: 'controllerchange' | 'message', event: Event = new Event(type)): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }

  listenerCount(type: 'controllerchange' | 'message'): number {
    return this.#listeners.get(type)?.size ?? 0;
  }
}

class TestTimers {
  readonly #callbacks = new Map<number, () => void>();
  #nextId = 1;

  readonly setTimeout = vi.fn((callback: () => void, _delayMs: number): number => {
    const id = this.#nextId;
    this.#nextId += 1;
    this.#callbacks.set(id, callback);
    return id;
  });

  readonly clearTimeout = vi.fn((id: number): void => {
    this.#callbacks.delete(id);
  });

  get pending(): number {
    return this.#callbacks.size;
  }

  fireAll(): void {
    const callbacks = [...this.#callbacks.values()];
    this.#callbacks.clear();
    for (const callback of callbacks) callback();
  }
}

function messageEvent(source: ServiceWorkerControlWorker, data: unknown): MessageEvent<unknown> {
  const event = new MessageEvent('message', { data });
  Object.defineProperty(event, 'source', { value: source });
  return event;
}

const exactPong = Object.freeze({
  type: SW_PONG,
  from: 'service-worker',
  frameVersion: SW_FRAME_VERSION,
  routingVersion: SW_ROUTING_VERSION,
  transportErrorToken: 'test-sw-token',
});

function transferredReplyPort(worker: Worker, attempt = 0): MessagePort {
  const port = worker.transfers[attempt]?.[0];
  if (!(port instanceof MessagePort)) throw new Error('missing transferred reply port');
  return port;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rifty service-worker control proof', () => {
  it('correlates every controller attempt to its dedicated reply port', async () => {
    const container = new Container();
    const previous = new Worker();
    const replacement = new Worker();
    const timers = new TestTimers();
    const close = vi.spyOn(MessagePort.prototype, 'close');
    container.controller = previous;

    let resolved = false;
    const proof = proveRiftyServiceWorkerControl({ container, timeoutMs: 1_000, timers });
    void proof.then(() => {
      resolved = true;
    });

    const staleReplyPort = transferredReplyPort(previous);
    container.controller = replacement;
    container.emit('controllerchange');
    const currentReplyPort = transferredReplyPort(replacement);
    expect(currentReplyPort).not.toBe(staleReplyPort);

    staleReplyPort.postMessage(exactPong);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolved).toBe(false);

    currentReplyPort.postMessage(exactPong);
    await expect(proof).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('never accepts an uncorrelated matching PONG from the global container bus', async () => {
    const container = new Container();
    const controller = new Worker();
    const impostor = new Worker();
    const timers = new TestTimers();
    const close = vi.spyOn(MessagePort.prototype, 'close');
    container.controller = controller;

    const proof = proveRiftyServiceWorkerControl({
      container,
      timeoutMs: 25,
      timers,
    });

    container.emit('message', messageEvent(impostor, exactPong));
    timers.fireAll();

    await expect(proof).rejects.toThrow('timed out');
    expect(container.listenerCount('message')).toBe(0);
    expect(timers.pending).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('cleans the proof after a synchronous controller postMessage failure', async () => {
    const container = new Container();
    const abort = new AbortController();
    const removeAbortListener = vi.spyOn(abort.signal, 'removeEventListener');
    const failure = new Error('controller is gone');
    const controller: ServiceWorkerControlWorker = {
      postMessage(): void {
        throw failure;
      },
    };
    const timers = new TestTimers();
    container.controller = controller;

    const proof = proveRiftyServiceWorkerControl({
      container,
      timeoutMs: 1_000,
      signal: abort.signal,
      timers,
    });

    await expect(proof).rejects.toBe(failure);
    expect(container.listenerCount('controllerchange')).toBe(0);
    expect(container.listenerCount('message')).toBe(0);
    expect(timers.setTimeout).toHaveBeenCalledTimes(1);
    expect(timers.clearTimeout).toHaveBeenCalledTimes(1);
    expect(removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(timers.pending).toBe(0);
  });

  it('re-proves a replacement controller and rejects the previous controller PONG', async () => {
    const container = new Container();
    const previous = new Worker();
    const replacement = new Worker();
    const timers = new TestTimers();
    container.controller = previous;

    let resolved = false;
    const proof = proveRiftyServiceWorkerControl({
      container,
      timeoutMs: 1_000,
      timers,
    });
    void proof.then(() => {
      resolved = true;
    });

    container.controller = replacement;
    container.emit('controllerchange', new Event('controllerchange'));
    transferredReplyPort(previous).postMessage(exactPong);
    await Promise.resolve();
    const acceptedPrevious = resolved;

    transferredReplyPort(replacement).postMessage(exactPong);
    await expect(proof).resolves.toBeUndefined();

    expect(acceptedPrevious).toBe(false);
    expect(replacement.messages).toEqual([
      { type: SW_PING, frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION },
    ]);
    expect(container.listenerCount('controllerchange')).toBe(0);
    expect(container.listenerCount('message')).toBe(0);
    expect(timers.pending).toBe(0);
  });

  it('accepts only a version-matching PONG from the actual controller', async () => {
    const container = new Container();
    const controller = new Worker();
    const impostor = new Worker();
    const timers = new TestTimers();
    container.controller = controller;

    const proof = proveRiftyServiceWorkerControl({ container, timeoutMs: 1_000, timers });
    expect(controller.messages).toEqual([
      { type: SW_PING, frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION },
    ]);

    container.emit('message', messageEvent(impostor, exactPong));
    const replyPort = transferredReplyPort(controller);
    replyPort.postMessage({
      ...exactPong,
      routingVersion: SW_ROUTING_VERSION + 1,
    });
    expect(container.listenerCount('message')).toBe(0);

    replyPort.postMessage(exactPong);
    await expect(proof).resolves.toBeUndefined();
    expect(container.listenerCount('controllerchange')).toBe(0);
    expect(container.listenerCount('message')).toBe(0);
    expect(timers.pending).toBe(0);
  });

  it('waits for a controller and proves that exact controller', async () => {
    const container = new Container();
    const controller = new Worker();
    const timers = new TestTimers();
    const proof = proveRiftyServiceWorkerControl({ container, timeoutMs: 1_000, timers });
    expect(container.listenerCount('controllerchange')).toBe(1);

    container.controller = controller;
    container.emit('controllerchange');
    expect(controller.messages).toHaveLength(1);
    transferredReplyPort(controller).postMessage(exactPong);

    await expect(proof).resolves.toBeUndefined();
    expect(container.listenerCount('controllerchange')).toBe(0);
    expect(container.listenerCount('message')).toBe(0);
    expect(timers.pending).toBe(0);
  });

  it('closes the active reply port on abort without a late success', async () => {
    const container = new Container();
    const controller = new Worker();
    const abort = new AbortController();
    const timers = new TestTimers();
    const close = vi.spyOn(MessagePort.prototype, 'close');
    container.controller = controller;
    const proof = proveRiftyServiceWorkerControl({
      container,
      timeoutMs: 1_000,
      signal: abort.signal,
      timers,
    });

    abort.abort('project closed');
    await expect(proof).rejects.toBeInstanceOf(ServiceWorkerControlAbortedError);
    expect(container.listenerCount('controllerchange')).toBe(0);
    expect(container.listenerCount('message')).toBe(0);
    expect(timers.pending).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('rejects in a finite bound when no controller appears', async () => {
    const container = new Container();
    const timers = new TestTimers();
    const proof = proveRiftyServiceWorkerControl({ container, timeoutMs: 25, timers });
    const observed = expect(proof).rejects.toThrow('timed out');

    timers.fireAll();
    await observed;
    expect(container.listenerCount('controllerchange')).toBe(0);
    expect(container.listenerCount('message')).toBe(0);
    expect(timers.pending).toBe(0);
  });

  it('[fault: provenance-lie] rejects stale v7 SW or missing/empty transportErrorToken and records proven token', async () => {
    for (const stale of [
      { ...exactPong, routingVersion: '7', transportErrorToken: undefined },
      { ...exactPong, transportErrorToken: undefined },
      { ...exactPong, transportErrorToken: '' },
    ]) {
      const container = new Container();
      const controller = new Worker();
      const timers = new TestTimers();
      container.controller = controller;
      const proof = proveRiftyServiceWorkerControl({ container, timeoutMs: 25, timers });
      transferredReplyPort(controller).postMessage(stale);
      await new Promise((resolve) => setTimeout(resolve, 0));
      timers.fireAll();
      await expect(proof).rejects.toThrow(/PONG/);
      expect(getSwTransportErrorToken(controller)).toBeUndefined();
    }

    const container = new Container();
    const controller = new Worker();
    const timers = new TestTimers();
    container.controller = controller;
    const proof = proveRiftyServiceWorkerControl({ container, timeoutMs: 1_000, timers });
    transferredReplyPort(controller).postMessage({
      ...exactPong,
      transportErrorToken: 'proven-nonce-abc',
    });
    await expect(proof).resolves.toBeUndefined();
    expect(getSwTransportErrorToken(controller)).toBe('proven-nonce-abc');
  });
});

describe('replacement before the first Worker', () => {
  class Replacement extends EventTarget {
    state = 'installing';
    postMessage = vi.fn();
    become(state: string): void {
      this.state = state;
      this.dispatchEvent(new Event('statechange'));
    }
  }

  function page(options: { controlled?: boolean; update?: () => Promise<unknown> } = {}) {
    const container = new Container();
    const timers = new TestTimers();
    if (options.controlled !== false) container.controller = new Worker();
    const registration = {
      installing: null as Replacement | null,
      waiting: null as Replacement | null,
      active: null as Replacement | null,
      update: vi.fn(options.update ?? (async () => {})),
    };
    let settled = false;
    const start = async (): Promise<void> => {
      settled = false;
      void awaitServiceWorkerReplacement(container, registration, timers).then(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { container, timers, registration, start, settled: () => settled };
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  // `active` = its install ended before the check did; it claims the page while it activates.
  it.each(['installing', 'waiting', 'active'] as const)(
    '%s: waits until it controls the page, not for its later `activated`',
    async (at) => {
      const next = new Replacement();
      const p = page({
        update: async () => {
          p.registration[at] = next;
        },
      });
      await p.start();
      next.become('installed');
      next.become('activating');
      await tick();
      expect(p.settled()).toBe(false);
      p.container.controller = next as unknown as Worker;
      p.container.emit('controllerchange');
      await tick();
      expect(p.settled()).toBe(true);
      expect(p.timers.pending).toBe(0);
      expect(p.container.listenerCount('controllerchange')).toBe(0);
      expect(getEventListeners(next, 'statechange')).toEqual([]);
    },
  );

  it('a page another registration controls: `activated` is the end', async () => {
    const p = page();
    const next = new Replacement();
    p.registration.installing = next;
    await p.start();
    expect(p.settled()).toBe(false);
    next.become('activated');
    await tick();
    expect(p.settled()).toBe(true);
  });

  it('checks nothing on a page no service worker controls: a first install replaces none', async () => {
    const p = page({ controlled: false });
    await p.start();
    expect(p.settled()).toBe(true);
    expect(p.registration.update).not.toHaveBeenCalled();
  });

  it('no controller beside an active service worker (hard reload): asks it for a claim, and lets a deploy take over', async () => {
    const p = page({ controlled: false });
    const active = new Replacement();
    active.state = 'activated';
    p.registration.active = active;
    const next = new Replacement();
    p.registration.update.mockImplementation(async () => {
      p.registration.installing = next;
    });
    await p.start();
    expect(active.postMessage.mock.calls).toEqual([
      [{ type: SW_CLAIM, frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION }, []],
    ]);
    p.container.controller = active as unknown as Worker;
    p.container.emit('controllerchange');
    await tick();
    expect(p.settled()).toBe(false);
    p.container.controller = next as unknown as Worker;
    p.container.emit('controllerchange');
    await tick();
    expect(p.settled()).toBe(true);
    expect(next.postMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['a page a service worker controls', true, 1],
    ['a page whose first open installed it', false, 0],
  ])(
    '[fault: unbounded-read] %s: later opens ask the server no more',
    async (_name, controlled, asked) => {
      const p = page({ controlled });
      await p.start();
      p.container.controller = new Worker();
      await p.start();
      expect(p.settled()).toBe(true);
      expect(p.registration.update).toHaveBeenCalledTimes(asked);

      // A replacement already under way is waited for all the same.
      const next = new Replacement();
      p.registration.installing = next;
      await p.start();
      expect(p.settled()).toBe(false);
      next.become('activated');
      await tick();
      expect(p.settled()).toBe(true);
    },
  );

  it('no deploy, the usual open: the active service worker controls the page, goes on at once', async () => {
    const p = page();
    const active = new Replacement();
    active.state = 'activated';
    p.registration.active = active;
    p.container.controller = active as unknown as Worker;
    await p.start();
    expect(p.settled()).toBe(true);
    expect(active.postMessage).not.toHaveBeenCalled();
    expect(p.timers.pending).toBe(0);
    expect(getEventListeners(active, 'statechange')).toEqual([]);
  });

  it('[fault: unbounded-read] a check that ends after the bound leaves no listener', async () => {
    let answer = (): void => {};
    const p = page({
      update: () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    });
    const late = new Replacement();
    await p.start();
    p.timers.fireAll();
    await tick();
    p.registration.installing = late;
    answer();
    await tick();
    expect(getEventListeners(late, 'statechange')).toEqual([]);
  });

  it.each([
    ['nothing new', async () => {}],
    ['[fault: false-fallback] offline', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('%s: goes on at once', async (_name, update) => {
    const p = page({ update });
    await p.start();
    expect(p.settled()).toBe(true);
    expect(p.timers.pending).toBe(0);
  });

  it('a deploy that fails to install replaces nothing: goes on', async () => {
    const p = page();
    const next = new Replacement();
    p.registration.installing = next;
    await p.start();
    next.become('redundant');
    await tick();
    expect(p.settled()).toBe(true);
  });

  it.each([
    ['the check hangs', () => new Promise<void>(() => {}), null],
    ['the replacement never activates', async () => {}, new Replacement()],
  ])('[fault: unbounded-read] %s: goes on at the bound', async (_name, update, waiting) => {
    const p = page({ update });
    p.registration.waiting = waiting;
    await p.start();
    expect(p.settled()).toBe(false);
    p.timers.fireAll();
    await tick();
    expect(p.settled()).toBe(true);
  });
});
