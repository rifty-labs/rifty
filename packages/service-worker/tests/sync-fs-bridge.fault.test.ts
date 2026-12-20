/**
 * Page side of the sync-fs bridge (ADR-0539, #914). `ServiceWorkerContainer`,
 * `ServiceWorkerRegistration` and `ServiceWorker` are absent browser APIs in Node.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectSyncFsBridge } from '../src/sync-fs-bridge.ts';

const OPEN = 'rifty-sync-fs-open/v1';
const REQUEST = 'rifty-sync-fs-request/v1';

function worker(answer = true): ServiceWorker & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    postMessage(message: { type: string; token: string }, transfer: MessagePort[]) {
      if (message.type !== OPEN) return;
      opened.push(message.token);
      if (answer) transfer[0]?.postMessage({ endpoint: `https://h/rifty/x/${message.token}` });
    },
  } as unknown as ServiceWorker & { opened: string[] };
}

function container(controller: ServiceWorker | null = null) {
  return Object.assign(new EventTarget(), { controller }) as EventTarget & {
    controller: ServiceWorker | null;
  };
}

function request(target: EventTarget, source: ServiceWorker, token: string): MessagePort {
  const reply = new MessageChannel();
  target.dispatchEvent(
    Object.assign(new Event('message'), {
      source,
      data: { type: REQUEST, token, bytes: new Uint8Array([1]), caller: 'c' },
      ports: [reply.port2],
    }),
  );
  return reply.port1;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('connectSyncFsBridge with a registration (page outside the scope)', () => {
  it('opens through registration.active without a controller', async () => {
    const active = worker();
    const page = container();
    const seen: string[] = [];
    const bridge = await connectSyncFsBridge(
      (_bytes, reply, caller) => {
        seen.push(caller);
        reply.close();
      },
      page as unknown as ServiceWorkerContainer,
      { active } as ServiceWorkerRegistration,
    );
    expect(bridge.endpoint).toBe(`https://h/rifty/x/${active.opened[0]}`);
    request(page, worker(), active.opened[0]!).close();
    request(page, active, active.opened[0]!).close();
    expect(seen).toEqual(['c']);
    bridge.dispose();
  });

  it('follows an SW update: the new active worker is the peer, the old one is not', async () => {
    const first = worker();
    const registration = { active: first as ServiceWorker };
    const page = container();
    const onRequest = vi.fn((_bytes: Uint8Array, reply: MessagePort) => reply.close());
    const bridge = await connectSyncFsBridge(
      onRequest,
      page as unknown as ServiceWorkerContainer,
      registration as ServiceWorkerRegistration,
    );
    const next = worker();
    registration.active = next;
    request(page, first, first.opened[0]!).close();
    expect(onRequest).not.toHaveBeenCalled();
    request(page, next, first.opened[0]!).close();
    expect(onRequest).toHaveBeenCalledOnce();
    bridge.dispose();
  });

  it('rejects at once when the registration has no active worker', async () => {
    await expect(
      connectSyncFsBridge(
        () => {},
        container() as unknown as ServiceWorkerContainer,
        { active: null } as ServiceWorkerRegistration,
      ),
    ).rejects.toThrow('rifty Service Worker is not active');
  });

  it('rejects when the active worker never answers the handshake', async () => {
    vi.useFakeTimers();
    const opening = connectSyncFsBridge(
      () => {},
      container() as unknown as ServiceWorkerContainer,
      { active: worker(false) } as ServiceWorkerRegistration,
    );
    const settled = expect(opening).rejects.toThrow(
      'rifty Service Worker child-process handshake timed out',
    );
    await vi.advanceTimersByTimeAsync(3000);
    await settled;
  });
});

describe('connectSyncFsBridge without a registration (default scope)', () => {
  it('still requires a controller', async () => {
    vi.useFakeTimers();
    const opening = connectSyncFsBridge(
      () => {},
      container() as unknown as ServiceWorkerContainer,
    );
    const settled = expect(opening).rejects.toThrow('no controlling rifty Service Worker');
    await vi.advanceTimersByTimeAsync(3000);
    await settled;
  });
});
