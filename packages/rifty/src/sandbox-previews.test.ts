import { bridgeCrossRealmPreview } from '@riftydev/net/page';
import type { RuntimeEvent } from '@riftydev/runtime-js';
import { SW_PING } from '@riftydev/service-worker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSandboxPreviews } from './sandbox-previews.ts';

// The page's side alone; the Service Worker that answers it: tests/no-coi/no-coi-ports-event.spec.ts.

/** The files every bridge loads late came (#2065), then a turn. */
const turn = async () => {
  const bridge = bridgeCrossRealmPreview(1);
  await bridge.files;
  bridge.dispose();
  await new Promise((resolve) => setImmediate(resolve));
};

describe('createSandboxPreviews', () => {
  /** What the Service Worker has not read yet: each its answer to one question. */
  let unread: (() => void)[];
  let told: string[];
  let previews: ReturnType<typeof createSandboxPreviews>;

  beforeEach(() => {
    unread = [];
    told = [];
    const controller = {
      postMessage(message: { type: string }, transfer?: [MessagePort]) {
        if (message.type === SW_PING) unread.push(() => transfer?.[0].postMessage('read'));
      },
    };
    const serviceWorker = Object.assign(new EventTarget(), {
      controller,
      getRegistration: async () => undefined,
    });
    vi.stubGlobal('navigator', { serviceWorker });
    previews = createSandboxPreviews('token', (event: RuntimeEvent) => {
      if (event.type === 'ports') told.push(event.ports.map(({ port }) => port).join(' '));
    });
  });
  afterEach(() => {
    previews.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const read = async () => {
    for (const answer of unread.splice(0)) answer();
    await turn();
    await turn();
  };

  it('tells a port once the Service Worker has read its name', async () => {
    previews.show([3000]);
    await turn();
    expect(told).toEqual([]);
    await read();
    expect(told).toEqual(['3000']);
    previews.show([3000, 3001]);
    await turn();
    expect(told).toEqual(['3000']);
    await read();
    expect(told).toEqual(['3000', '3000 3001']);
  });

  it('tells the set as it is by then, a port it knows at once', async () => {
    previews.show([3000]);
    await read();
    previews.show([3000, 3001]);
    previews.show([3000]);
    previews.show([]);
    previews.show([3000]);
    await read();
    expect(told).toEqual(['3000', '', '3000']);
  });

  it('tells no port of a Worker that is gone', async () => {
    previews.show([3000]);
    previews.clear();
    await read();
    expect(told).toEqual([]);
  });

  it('gives `startBin` its URL no sooner', async () => {
    const done = vi.fn();
    void previews.mount(3000).then(done);
    await turn();
    expect(done).not.toHaveBeenCalled();
    await read();
    expect(done).toHaveBeenCalledWith({ port: 3000, previewUrl: '/preview/3000/' });
  });

  it('gives no URL of a Worker that went meanwhile, also where the next one has the port', async () => {
    const first = previews.mount(3000);
    previews.clear();
    const second = previews.mount(3000);
    await expect(first).rejects.toMatchObject({ name: 'WorkerTerminated' });
    await read();
    await expect(second).resolves.toEqual({ port: 3000, previewUrl: '/preview/3000/' });
  });

  it('waits 5 s for a Service Worker that does not answer', async () => {
    vi.useFakeTimers();
    previews.show([3000]);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(told).toEqual(['3000']);
  });
});
