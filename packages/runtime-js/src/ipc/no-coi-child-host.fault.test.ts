/**
 * ADR-0673, the owner's side of a no-COI child: what a parent's realm may ask of it, in any order.
 * `Worker` is an absent browser API in Node: this one records what the owner constructs and ends.
 */
import { publishKernelSyncApi } from '@riftydev/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type NoCoiChildRequest,
  endNoCoiChild,
  holdNoCoiEnds,
  hostNoCoiChild,
  noCoiChildHost,
  setNoCoiChildHostPort,
  settleNoCoiEnds,
} from './no-coi-child-host.ts';
import { spawnNoCoiChild } from './no-coi-child-process.ts';
import {
  createNoCoiChildSyncApi,
  openNoCoiChildRoute,
  setNoCoiChildTransport,
} from './no-coi-child-transport.ts';
import type { NoCoiChildInit } from './no-coi-child-worker.ts';

class RecordingWorker extends EventTarget {
  static made: RecordingWorker[] = [];
  posted: { data: NoCoiChildInit; transfer: MessagePort[] }[] = [];
  terminated = false;
  constructor(readonly url: string) {
    super();
    RecordingWorker.made.push(this);
    for (const check of [...checks]) check();
  }
  postMessage(data: NoCoiChildInit, transfer: MessagePort[]): void {
    this.posted.push({ data, transfer });
  }
  terminate(): void {
    this.terminated = true;
    for (const check of [...checks]) check();
  }
  ready(): void {
    this.dispatchEvent(new MessageEvent('message', { data: { type: 'no-coi-child-ready' } }));
  }
  /** The host port the owner gave it: what its realm asks its children by. */
  host(): MessagePort {
    const port = this.posted[0]?.transfer.at(-1);
    if (!port) throw new Error('not initialised');
    return port;
  }
}

const checks = new Set<() => void>();
/** Settles at the Worker construction or end that meets it: a port's message is read in its own time. */
const until = (met: () => boolean) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (!met()) return;
      checks.delete(check);
      resolve();
    };
    checks.add(check);
    check();
  });
/** The other end closed it, or dropped it undelivered: all it sent before is heard. */
const closed = (port: MessagePort) =>
  new Promise<void>((resolve) => port.addEventListener('close', () => resolve(), { once: true }));
const open: MessagePort[] = [];
const routes: ReturnType<typeof openNoCoiChildRoute>[] = [];

/** A child's request as a parent builds it, with the route it opened for it (its own caller). */
function request(token: string, endpoint?: string) {
  const route = openNoCoiChildRoute(false);
  routes.push(route);
  const events = new MessageChannel();
  const control = new MessageChannel();
  const stdin = new MessageChannel();
  const heard: unknown[] = [];
  events.port1.onmessage = (event) => heard.push(event.data);
  const over = closed(events.port1);
  open.push(events.port1, control.port1, stdin.port1);
  const init = {
    type: 'no-coi-child-init',
    transport: { ...route.transport, endpoint: endpoint ?? route.transport.endpoint },
  };
  return {
    heard,
    /** The owner is done with its lane. */
    over,
    request: {
      token,
      init: init as unknown as NoCoiChildInit,
      transfer: [control.port2, stdin.port2],
      events: events.port2,
    } satisfies NoCoiChildRequest,
  };
}

beforeEach(() => {
  RecordingWorker.made = [];
  vi.stubGlobal('Worker', RecordingWorker);
  setNoCoiChildTransport({
    endpoint: 'https://h/__rifty_sync_fs/s?answers=marked',
    workerUrl: '/c.js',
  });
});

afterEach(() => {
  for (const route of routes.splice(0)) route.close();
  for (const port of open.splice(0)) port.close();
  checks.clear();
  vi.unstubAllGlobals();
});

describe('a no-COI child at the owner', () => {
  it('starts on its parent’s request, gets its init at its ready and its own route, which its end refuses', async () => {
    const { request: asked } = request('a');
    hostNoCoiChild(asked);
    const [worker] = RecordingWorker.made;
    expect(worker?.url).toBe('/c.js');
    expect(worker?.posted).toEqual([]);
    worker?.ready();
    const endpoint = new URL(worker?.posted[0]?.data.transport.endpoint ?? '');
    expect(endpoint.href).toBe(asked.init.transport.endpoint);
    // Its caller is its route's, not the token its parent ends it by.
    expect(endpoint.searchParams.get('caller')).not.toBe('a');
    expect(worker?.posted[0]?.transfer).toHaveLength(3);
    endNoCoiChild('a');
    expect(worker?.terminated).toBe(true);
    // Its route is gone: what it still asks by it, a child here, is refused.
    const late = request('a-late', endpoint.href);
    hostNoCoiChild(late.request);
    await late.over;
    expect([RecordingWorker.made, late.heard]).toEqual([
      [worker],
      [{ type: 'error', message: "the no-COI child's route is refused" }],
    ]);
  });

  it('gets its init where a program replaced `Promise` in its parent’s realm', async () => {
    vi.stubGlobal(
      'FileSystemSyncAccessHandle',
      class {
        get mode() {
          return 'readwrite-unsafe';
        }
      },
    );
    const getDirectory = () => Promise.reject(new DOMException('no', 'SecurityError'));
    vi.stubGlobal('navigator', { locks: navigator.locks, storage: { getDirectory } });
    const { request: asked } = request('replaced');
    vi.stubGlobal('Promise', class extends Promise<unknown> {});
    hostNoCoiChild(asked);
    const [worker] = RecordingWorker.made;
    worker?.ready();
    await vi.waitFor(() => expect(worker?.posted).toHaveLength(1));
    expect(worker?.posted[0]?.data.replies).toEqual({ refused: 'SecurityError: no' });
    endNoCoiChild('replaced');
  });

  it.each([
    [new Error('mine'), 'Error: mine'],
    [Object.create(null), 'an error without a text'],
  ])('gets its init where a program’s own `navigator.storage` throws (%#)', (thrown, refused) => {
    const storage = () => {
      throw thrown;
    };
    vi.stubGlobal('navigator', Object.defineProperty({}, 'storage', { get: storage }));
    hostNoCoiChild(request('throwing').request);
    const [worker] = RecordingWorker.made;
    worker?.ready();
    expect(worker?.posted[0]?.data.replies).toEqual({ refused });
    endNoCoiChild('throwing');
    expect(worker?.terminated).toBe(true);
  });

  it('an end before its start: that start starts nothing', async () => {
    endNoCoiChild('early');
    const { heard, over, request: asked } = request('early');
    hostNoCoiChild(asked);
    await over;
    expect([RecordingWorker.made, heard]).toEqual([[], []]);
    // Kept once only: the token can start a child again.
    hostNoCoiChild(request('early').request);
    expect(RecordingWorker.made).toHaveLength(1);
    endNoCoiChild('early');
  });

  it('a repeated or unknown end ends nothing else', () => {
    hostNoCoiChild(request('one').request);
    hostNoCoiChild(request('two').request);
    const [one, two] = RecordingWorker.made;
    endNoCoiChild('one');
    endNoCoiChild('one');
    endNoCoiChild('nobody');
    expect([one?.terminated, two?.terminated]).toEqual([true, false]);
    endNoCoiChild('two');
    expect(two?.terminated).toBe(true);
  });

  it('a token taken starts nothing and leaves the child that has it', async () => {
    hostNoCoiChild(request('same').request);
    const again = request('same');
    hostNoCoiChild(again.request);
    await again.over;
    expect(RecordingWorker.made).toHaveLength(1);
    expect(again.heard).toEqual([{ type: 'error', message: 'no-COI child token is taken' }]);
    expect(RecordingWorker.made[0]?.terminated).toBe(false);
    endNoCoiChild('same');
    expect(RecordingWorker.made[0]?.terminated).toBe(true);
  });

  it('a child whose route is gone starts nothing', async () => {
    const gone = openNoCoiChildRoute(false);
    gone.close();
    const orphan = request('orphan', gone.transport.endpoint);
    hostNoCoiChild(orphan.request);
    await orphan.over;
    expect(RecordingWorker.made).toEqual([]);
    expect(orphan.heard).toEqual([
      { type: 'error', message: "the no-COI child's route is refused" },
    ]);
  });

  it('a parent ended before its child’s ready ends the child, which never gets its init', async () => {
    hostNoCoiChild(request('parent').request);
    const [parent] = RecordingWorker.made;
    parent?.ready();
    const { request: asked } = request('child');
    parent
      ?.host()
      .postMessage({ token: asked.token, init: asked.init }, [asked.events, ...asked.transfer]);
    await until(() => RecordingWorker.made.length === 2);
    const child = RecordingWorker.made[1];
    expect(child?.url).toBe('/c.js');
    endNoCoiChild('parent');
    child?.ready();
    expect([parent?.terminated, child?.terminated, child?.posted]).toEqual([true, true, []]);
  });

  it('a start its parent sent before its end, or a frame of another shape, starts nothing', async () => {
    hostNoCoiChild(request('sender').request);
    const [sender] = RecordingWorker.made;
    sender?.ready();
    const port = sender?.host() as MessagePort;
    port.postMessage({ token: 'x', init: {} });
    const lane = new MessageChannel();
    port.postMessage({ token: 7, init: {} }, [lane.port1]);
    await closed(lane.port2);
    expect(RecordingWorker.made).toHaveLength(1);
    const { over, request: late } = request('late');
    port.postMessage({ token: late.token, init: late.init }, [late.events, ...late.transfer]);
    endNoCoiChild('sender');
    await over;
    expect(RecordingWorker.made).toHaveLength(1);
    // The token it named is not taken: it was never started.
    hostNoCoiChild(request('late').request);
    expect(RecordingWorker.made).toHaveLength(2);
    endNoCoiChild('late');
  });

  it('each parent’s children are its own: ending one parent ends only those it started', async () => {
    const parents = ['p1', 'p2'].map((token) => {
      hostNoCoiChild(request(token).request);
      const worker = RecordingWorker.made.at(-1) as RecordingWorker;
      worker.ready();
      return worker;
    });
    for (const [i, parent] of parents.entries()) {
      const { request: asked } = request(`c${i + 1}`);
      parent
        .host()
        .postMessage({ token: asked.token, init: asked.init }, [asked.events, ...asked.transfer]);
    }
    await until(() => RecordingWorker.made.length === 4);
    const [, , c1, c2] = RecordingWorker.made;
    endNoCoiChild('p1');
    expect([c1?.terminated, c2?.terminated]).toEqual([true, false]);
    endNoCoiChild('c2');
    expect(c2?.terminated).toBe(true);
    endNoCoiChild('p2');
  });

  it('a Worker error reaches its parent until its end, not after', async () => {
    const { heard, over, request: asked } = request('failing');
    hostNoCoiChild(asked);
    const [worker] = RecordingWorker.made;
    const fail = (message: string) =>
      worker?.dispatchEvent(Object.assign(new Event('error', { cancelable: true }), { message }));
    fail('boom');
    endNoCoiChild('failing');
    fail('late');
    await over;
    expect(heard).toEqual([{ type: 'error', message: 'boom' }]);
  });
});

describe('the Workers a program leaves behind', () => {
  it.each([
    [false, 'the owner runs on: they are terminated'],
    [true, 'the owner is replaced: they are left to end with it, their notices would be dropped'],
  ])('realm ends %s: %s; refused from the first moment either way', async (realmEnds, _why) => {
    const { request: asked } = request('left');
    hostNoCoiChild(asked);
    RecordingWorker.made[0]?.ready();
    holdNoCoiEnds();
    endNoCoiChild('left');
    expect(RecordingWorker.made[0]?.terminated).toBe(false);
    const late = request('late', asked.init.transport.endpoint);
    hostNoCoiChild(late.request);
    await late.over;
    expect(late.heard).toEqual([{ type: 'error', message: expect.stringContaining('refused') }]);
    settleNoCoiEnds(realmEnds);
    expect(RecordingWorker.made.map(({ terminated }) => terminated)).toEqual([!realmEnds]);
    // The next end is at once again.
    const { request: next } = request('next');
    hostNoCoiChild(next);
    endNoCoiChild('next');
    expect(RecordingWorker.made[1]?.terminated).toBe(true);
    // This realm still lives, its last flush held: what the program left does not run on.
    await vi.waitFor(() => expect(RecordingWorker.made[0]?.terminated).toBe(true));
  });
});

// Before the nested parent below: from there on this realm asks another owner.
describe('a no-COI child as its parent starts it', () => {
  const start = () => {
    const child = spawnNoCoiChild('node server.js', ['/server.js'], { cwd: '/', ipc: 'none' });
    if (child instanceof Error) throw child;
    return child;
  };

  it('is asked for in the call: a parent that blocks next waits for a child that runs', () => {
    const { handle } = start();
    expect(RecordingWorker.made).toHaveLength(1);
    handle.kill('SIGKILL');
  });

  it('outlives a `Promise` and a `crypto.randomUUID` of its parent’s program', async () => {
    const { Promise: HostPromise } = globalThis;
    const uuid = vi
      .spyOn(crypto, 'randomUUID')
      .mockReturnValue('00000000-0000-4000-8000-000000000000');
    globalThis.Promise = class extends HostPromise<never> {
      constructor() {
        throw new Error('fake');
        // biome-ignore lint/correctness/noUnreachable: a derived constructor calls super
        super(() => {});
      }
    } as unknown as PromiseConstructor;
    const ended: unknown[] = [];
    const children = [start(), start()];
    for (const { handle } of children) handle.on('exit', (code) => ended.push(code));
    await new HostPromise((resolve) => setTimeout(resolve, 0));
    globalThis.Promise = HostPromise;
    uuid.mockRestore();
    expect([ended, RecordingWorker.made.map(({ terminated }) => terminated)]).toEqual([
      [],
      [false, false],
    ]);
    children[1]?.handle.kill('SIGKILL');
    expect(RecordingWorker.made.map(({ terminated }) => terminated)).toEqual([false, true]);
    children[0]?.handle.kill('SIGKILL');
  });

  it('killed in the same turn, its Worker is ended and it exits once by the signal', async () => {
    const { handle } = start();
    const exits: unknown[] = [];
    const exited = new Promise<void>((resolve) =>
      handle.on('exit', (code, signal) => {
        exits.push([code, signal]);
        resolve();
      }),
    );
    handle.kill('SIGKILL');
    await exited;
    await until(() => RecordingWorker.made[0]?.terminated === true);
    RecordingWorker.made[0]?.ready();
    expect(RecordingWorker.made.map(({ posted }) => posted)).toEqual([[]]);
    expect(exits).toEqual([[null, 'SIGKILL']]);
  });
});

describe('a nested parent ends its child', () => {
  it('by a sync call that returns once its Worker is ended, asked again while the owner is blocked; owner unreachable, by its port; never a throw', async () => {
    hostNoCoiChild(request('nested-parent').request);
    const [parent] = RecordingWorker.made;
    parent?.ready();
    // What runs in the parent's realm: its host port, its sync API.
    setNoCoiChildHostPort(parent?.host() as MessagePort);
    const host = noCoiChildHost();
    const child = async (token: string) => {
      const before = RecordingWorker.made.length;
      host.start(request(token).request);
      await until(() => RecordingWorker.made.length > before);
      return RecordingWorker.made.at(-1) as RecordingWorker;
    };
    // No sync API at all (the bootstrap never ran).
    const first = await child('n1');
    expect(() => host.end('n1')).not.toThrow();
    await until(() => first.terminated);
    expect(first.terminated).toBe(true);
    // The owner is unreachable: the page gone (the SW's 503), no Service Worker, a refused route.
    // What the child's transport throws when the marking SW answers `code` (XHR: absent in Node).
    const failed = (code: number): unknown => {
      vi.stubGlobal(
        'XMLHttpRequest',
        class {
          status = code;
          response = null;
          open() {}
          send() {}
          getResponseHeader = () => 'v1';
        },
      );
      try {
        createNoCoiChildSyncApi('https://h/__rifty_sync_fs/s?answers=marked').call('stat', {});
      } catch (error) {
        return error;
      }
      throw new Error('answered');
    };
    let answer: (method: string, token: unknown) => unknown = () => {
      throw failed(503);
    };
    publishKernelSyncApi({
      call: (method, token) => answer(method, token),
      callBinary: () => null,
    });
    const second = await child('n2');
    expect(() => host.end('n2')).not.toThrow();
    expect(second.terminated).toBe(false);
    await until(() => second.terminated);
    expect(second.terminated).toBe(true);
    // Answered, as the owner's handler does.
    answer = (method, token) => {
      expect(method).toBe('no-coi-child.end');
      endNoCoiChild(token as string);
      return null;
    };
    const third = await child('n3');
    host.end('n3');
    expect(third.terminated).toBe(true);
    // The owner or the page blocked (the SW's 504): asked again until answered, so the child is
    // ended before its parent hears of it, as when answered at once.
    let blocked = 2;
    const answered = answer;
    answer = (method, token) => {
      if (blocked-- > 0) throw failed(504);
      return answered(method, token);
    };
    const fourth = await child('n4');
    host.end('n4');
    expect([blocked, fourth.terminated]).toEqual([-1, true]);
    endNoCoiChild('nested-parent');
  });
});
