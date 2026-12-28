/** The contract of a {@link PreviewOwnerBinding} (ADR-0125), by the window binding. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirstWindowOwnerBinding } from '../src/owner-binding-window.ts';
import {
  SW_FRAME_VERSION,
  SW_PREVIEW_GOODBYE,
  SW_PREVIEW_READY,
  SW_ROUTING_VERSION,
} from '../src/protocol.ts';

type MockClient = {
  id: string;
  type: ClientTypes;
  postMessage: ReturnType<typeof vi.fn>;
};

function makeMockClient(id: string, type: ClientTypes = 'window'): MockClient {
  return {
    id,
    type,
    postMessage: vi.fn<(message: unknown, transfer: Transferable[]) => void>(),
  };
}

interface MockScope {
  clients: {
    get: ReturnType<typeof vi.fn>;
    matchAll: ReturnType<typeof vi.fn>;
  };
  listeners: Record<string, ((event: unknown) => void)[]>;
  addEventListener: (type: string, fn: (event: unknown) => void) => void;
  removeEventListener: (type: string, fn: (event: unknown) => void) => void;
  postMessage: (data: unknown, source: MockClient) => void;
  removeClient: (id: string) => void;
}

function makeMockScope(initial: MockClient[]): MockScope {
  const table = new Map<string, MockClient>();
  for (const c of initial) table.set(c.id, c);
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  return {
    clients: {
      get: vi.fn(async (id: string) => table.get(id)),
      matchAll: vi.fn(async (opts?: { type?: ClientTypes; includeUncontrolled?: boolean }) => {
        const want = opts?.type;
        const all = [...table.values()];
        if (!want) return all;
        return all.filter((c) => c.type === want);
      }),
    },
    listeners,
    addEventListener(type, fn): void {
      const arr = listeners[type] ?? [];
      arr.push(fn);
      listeners[type] = arr;
    },
    removeEventListener(type, fn): void {
      const arr = listeners[type];
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i !== -1) arr.splice(i, 1);
    },
    postMessage(data, source): void {
      const messageListeners = listeners.message ?? [];
      const event = { data, source };
      for (const fn of messageListeners) fn(event);
    },
    removeClient(id): void {
      table.delete(id);
    },
  };
}

/** One window that serves the page's ports and names none (the historical ready frame). */
function build(scope: MockScope) {
  const owner = makeMockClient('window-A', 'window');
  scope.clients.matchAll.mockClear();
  scope.clients.get.mockClear();
  // One table, so `removeClient` reaches both `clients.get` and `clients.matchAll`.
  const table = new Map<string, MockClient>([['window-A', owner]]);
  (scope.clients.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    async (id: string) => table.get(id),
  );
  (scope.clients.matchAll as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    async (matchOpts?: { type?: ClientTypes }) => {
      const all = [...table.values()];
      if (!matchOpts?.type) return all;
      return all.filter((c) => c.type === matchOpts.type);
    },
  );
  scope.removeClient = (id: string): void => {
    table.delete(id);
  };
  const binding = new FirstWindowOwnerBinding();
  const subscription = binding.subscribeReadiness(scope as unknown as ServiceWorkerGlobalScope);
  const ready = (): void =>
    scope.postMessage(
      {
        type: SW_PREVIEW_READY,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      },
      owner,
    );
  const goodbye = (): void =>
    scope.postMessage(
      {
        type: SW_PREVIEW_GOODBYE,
        frameVersion: SW_FRAME_VERSION,
        routingVersion: SW_ROUTING_VERSION,
      },
      owner,
    );
  const mismatch = (): void =>
    scope.postMessage(
      { type: SW_PREVIEW_READY, frameVersion: '999', routingVersion: SW_ROUTING_VERSION },
      owner,
    );
  return {
    binding,
    subscription,
    owner,
    ownerId: owner.id,
    clientType: 'window',
    resolveContext: { clientId: owner.id, port: 3000 },
    postReady: ready,
    postGoodbye: goodbye,
    postMismatchedReady: mismatch,
  };
}

describe('PreviewOwnerBinding contract', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves a ready owner for a preview fetch and dispatches', async () => {
    const scope = makeMockScope([]);
    const env = build(scope);
    env.postReady();
    const ownerId = env.ownerId;
    // The binding should report the owner as ready synchronously after
    // the ready frame is processed.
    expect(env.subscription.readiness.isReady(ownerId)).toBe(true);
    const owner = await env.binding.resolveOwner(
      scope as unknown as ServiceWorkerGlobalScope,
      new Request('http://x/preview/3000/'),
      env.resolveContext.clientId,
      env.resolveContext.port,
    );
    expect(owner?.id).toBe(env.ownerId);
    expect(owner?.type).toBe(env.clientType);
    env.subscription.teardown();
  });

  it('tells the ports of one project from those of another by the token', async () => {
    const scope = makeMockScope([]);
    const env = build(scope);
    for (const [ownerToken, port] of [
      ['left', 5173],
      ['left', 3000],
      ['right', 4000],
    ])
      scope.postMessage(
        {
          type: SW_PREVIEW_READY,
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          ports: [port],
          ownerToken,
        },
        env.owner,
      );
    const together = (other: number) =>
      env.binding.ownsTogether?.(
        scope as unknown as ServiceWorkerGlobalScope,
        env.ownerId,
        5173,
        other,
      );
    expect(await Promise.all([3000, 4000, 3999].map(together))).toEqual([true, false, false]);
    env.subscription.teardown();
  });

  it('returns null from resolveOwner when no owner is registered', async () => {
    const scope = makeMockScope([]);
    const env = build(scope);
    scope.removeClient(env.ownerId);
    const owner = await env.binding.resolveOwner(
      scope as unknown as ServiceWorkerGlobalScope,
      new Request('http://x/preview/3000/'),
      null, // suppress the clientId-direct path for the window
      env.resolveContext.port,
    );
    expect(owner).toBeNull();
    env.subscription.teardown();
  });

  it('marks the owner as mismatched and waitForReady resolves with "mismatch"', async () => {
    const scope = makeMockScope([]);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const env = build(scope);
      env.postMismatchedReady();
      expect(env.subscription.readiness.isMismatched(env.ownerId)).toBe(true);
      const outcome = await env.subscription.readiness.waitForReady(env.ownerId, 1_000);
      expect(outcome).toBe('mismatch');
      env.subscription.teardown();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('drops the owner from the ready set on goodbye', async () => {
    const scope = makeMockScope([]);
    const env = build(scope);
    env.postReady();
    expect(env.subscription.readiness.isReady(env.ownerId)).toBe(true);
    env.postGoodbye();
    expect(env.subscription.readiness.isReady(env.ownerId)).toBe(false);
    env.subscription.teardown();
  });

  it('waitForReady resolves with "timeout" if the owner never readies', async () => {
    const scope = makeMockScope([]);
    const env = build(scope);
    const waitP = env.subscription.readiness.waitForReady(env.ownerId, 500);
    await vi.advanceTimersByTimeAsync(501);
    const outcome = await waitP;
    expect(outcome).toBe('timeout');
    env.subscription.teardown();
  });

  it('nextRequestId increments per call and is independent across instances', () => {
    const scope1 = makeMockScope([]);
    const env1 = build(scope1);
    expect(env1.subscription.readiness.nextRequestId()).toBe(1);
    expect(env1.subscription.readiness.nextRequestId()).toBe(2);
    const scope2 = makeMockScope([]);
    const env2 = build(scope2);
    expect(env2.subscription.readiness.nextRequestId()).toBe(1);
    expect(env1.subscription.readiness.nextRequestId()).toBe(3);
    env1.subscription.teardown();
    env2.subscription.teardown();
  });
});

describe('FirstWindowOwnerBinding without a clientId', () => {
  it('preserves the historical fallback-to-first-window behaviour with one-shot warn', async () => {
    const scope = makeMockScope([]);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a = makeMockClient('client-A', 'window');
      const b = makeMockClient('client-B', 'window');
      const table = new Map([
        ['client-A', a],
        ['client-B', b],
      ]);
      (scope.clients.get as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) =>
        table.get(id),
      );
      (scope.clients.matchAll as ReturnType<typeof vi.fn>).mockImplementation(
        async (matchOpts?: { type?: ClientTypes }) => {
          const all = [...table.values()];
          if (!matchOpts?.type) return all;
          return all.filter((c) => c.type === matchOpts.type);
        },
      );
      const binding = new FirstWindowOwnerBinding();
      const sub = binding.subscribeReadiness(scope as unknown as ServiceWorkerGlobalScope);
      // No clientId — falls back to the first controlled window once,
      // warns once per scope.
      const owner1 = await binding.resolveOwner(
        scope as unknown as ServiceWorkerGlobalScope,
        new Request('http://x/preview/3000/'),
        null,
        3000,
      );
      expect(owner1?.id).toBe('client-A');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const owner2 = await binding.resolveOwner(
        scope as unknown as ServiceWorkerGlobalScope,
        new Request('http://x/preview/3000/'),
        null,
        3000,
      );
      expect(owner2?.id).toBe('client-A');
      // Second fallback — no extra warning (dedup keyed by scope).
      expect(warnSpy).toHaveBeenCalledTimes(1);
      sub.teardown();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
