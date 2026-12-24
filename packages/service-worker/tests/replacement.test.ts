import { getEventListeners } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { SW_CLAIM, SW_FRAME_VERSION, SW_ROUTING_VERSION } from '../src/protocol.ts';
import { awaitServiceWorkerReplacement } from '../src/replacement.ts';

class Container {
  controller: object | null = null;
  readonly #listeners = new Map<'controllerchange', Set<EventListener>>();

  addEventListener(type: 'controllerchange', listener: EventListener): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: 'controllerchange', listener: EventListener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  emit(type: 'controllerchange', event: Event = new Event(type)): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }

  listenerCount(type: 'controllerchange'): number {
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
    if (options.controlled !== false) container.controller = {};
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
      p.container.controller = next;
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
    p.container.controller = active;
    p.container.emit('controllerchange');
    await tick();
    expect(p.settled()).toBe(false);
    p.container.controller = next;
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
      p.container.controller = {};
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

  it('[fault: observable-order] a second open during the check waits for the deploy it finds', async () => {
    let answer = (): void => {};
    const p = page({
      controlled: false,
      update: () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    });
    const active = new Replacement();
    active.state = 'activated';
    p.registration.active = active;
    await p.start();
    await p.start();
    expect(p.settled()).toBe(false);
    const next = new Replacement();
    p.registration.installing = next;
    answer();
    await tick();
    expect(p.settled()).toBe(false);
    p.container.controller = next;
    p.container.emit('controllerchange');
    await tick();
    expect(p.settled()).toBe(true);
    expect(p.registration.update).toHaveBeenCalledTimes(1);
  });

  it('no deploy, the usual open: the active service worker controls the page, goes on at once', async () => {
    const p = page();
    const active = new Replacement();
    active.state = 'activated';
    p.registration.active = active;
    p.container.controller = active;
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
