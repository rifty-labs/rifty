import { PREVIEW_TRANSPORT_ERROR_HEADER } from '@riftydev/io';
import {
  SW_FRAME_VERSION,
  SW_PING,
  SW_PONG,
  SW_ROUTING_VERSION,
  type SwTokenContainer,
  recordSwTransportErrorToken,
} from '@riftydev/service-worker';
import { describe, expect, it, vi } from 'vitest';
import {
  type PreviewFrameHost,
  type PreviewFrameLike,
  newestPreview,
  openPreviewTab,
  previewPrefixFromUrl,
  runPreviewAsk,
  runPreviewFrameWarmup,
} from './preview-panel-core.ts';
import type { PreviewWarmupConfig } from './preview-warmup.ts';

class FakeFrame implements PreviewFrameLike {
  onLoad: (() => void) | null = null;
  readonly srcWrites: string[] = [];
  constructor(private readonly log: string[]) {}
  addEventListener(_type: 'load', listener: () => void, _options: { once: boolean }): void {
    this.onLoad = listener;
  }
  get src(): string {
    return this.srcWrites.at(-1) ?? 'about:blank';
  }
  set src(url: string) {
    this.srcWrites.push(url);
    this.log.push(`src:${url}`);
  }
}

/** Runs until the first late phase, as a panel closed at that moment: the phase, or how it ended. */
async function phaseOf(url: string, host: PreviewFrameHost, cfg: PreviewWarmupConfig) {
  let told: string | undefined;
  const ended = await runPreviewFrameWarmup(
    url,
    {
      ...host,
      isAlive: () => told === undefined,
      late: (phase) => {
        told = phase;
      },
    },
    cfg,
  );
  return told ?? ended;
}

/** One-frame world: remount swaps in a fresh frame (what the keyed epoch bump
 * does client-side) and logs ordering. */
function makeHost(overrides: Partial<PreviewFrameHost> = {}) {
  const log: string[] = [];
  const frames: FakeFrame[] = [new FakeFrame(log)];
  let wake: (() => void) | null = null;
  const host: PreviewFrameHost = {
    fetchImpl: async () => new Response('ok'),
    currentFrame: () => frames.at(-1),
    remountFrame: () => {
      log.push('remount');
      frames.push(new FakeFrame(log));
    },
    committed: vi.fn(() => true),
    late: vi.fn(),
    armWake: () =>
      new Promise<void>((resolve) => {
        wake = resolve;
      }),
    fireWake: vi.fn(() => wake?.()),
    isAlive: () => true,
    ...overrides,
  };
  return { host, log, frames };
}

describe('preview-panel-core', () => {
  it('open-tab passes the exact registry-routed URL to the App callback', () => {
    const routedUrl = '/owner-routes/session-a/preview-5174';
    const onOpenTab = vi.fn();
    const openWindow = vi.fn();
    openPreviewTab(routedUrl, onOpenTab, openWindow);
    expect(onOpenTab).toHaveBeenCalledTimes(1);
    expect(onOpenTab).toHaveBeenCalledWith(routedUrl);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('open-tab without a callback uses the exact registry-routed URL, never a port-derived route', () => {
    const routedUrl = '/owner-routes/session-a/preview-3000';
    const openWindow = vi.fn();
    openPreviewTab(routedUrl, undefined, openWindow);
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith(routedUrl, '_blank');
  });

  it('probes the route with a no-store GET and drains the body before reporting ok', async () => {
    let cancelled = false;
    const inits: RequestInit[] = [];
    const { host } = makeHost({
      fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init) inits.push(init);
        return new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
        );
      },
    });
    await expect(runPreviewFrameWarmup('/preview/5174/', host)).resolves.toBe('live');
    expect(inits[0]).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(cancelled).toBe(true); // body drained — no h2 stream left dangling
  });

  it('chooses the newest port that serves a page, or the newest while none does', () => {
    const [first, api, second] = [3000, 3001, 5173].map((port) => ({ url: `/preview/${port}/` }));
    if (!first || !api || !second) throw new Error('unreachable');
    const answers = new Map([[api.url, false]]);
    expect(newestPreview([], answers)).toBeUndefined();
    expect(newestPreview([first, second, api], answers)).toBe(api);
    answers.set(first.url, true);
    expect(newestPreview([first, second, api], answers)).toBe(first);
    answers.set(second.url, true);
    expect(newestPreview([first, second, api], answers)).toBe(second);
    expect(newestPreview([second, first, api], answers)).toBe(first);
  });

  it.each([
    [200, 'text/html', true],
    [200, 'TEXT/HTML; charset=utf-8', true],
    [300, 'text/html', true],
    [404, 'text/html', false],
    [200, 'application/json', false],
    [200, 'text/html-fragment', false],
    [200, null, false],
  ])('an answer %i with type %s is a page: %s', async (status, type, page) => {
    const onAnswer = vi.fn();
    const headers = new Headers(type === null ? [] : [['content-type', type]]);
    const { host } = makeHost({
      fetchImpl: async () => new Response(new Uint8Array(1), { status, headers }),
      onAnswer,
    });
    await runPreviewAsk('/preview/5173/', host);
    expect(onAnswer.mock.calls).toEqual([[page]]);
  });

  it('asks again after an answer that took too long, and reports only the one that came', async () => {
    const onAnswer = vi.fn();
    let asked = 0;
    const { host } = makeHost({
      fetchImpl: (_input, init) =>
        ++asked < 3
          ? new Promise((_, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
            })
          : Promise.resolve(new Response('', { headers: { 'content-type': 'text/html' } })),
      onAnswer,
    });
    await runPreviewAsk('/preview/5173/', host, {
      warmupTimeoutMs: 5_000,
      warmupIntervalMs: 1,
      probeTimeoutMs: 5,
      commitTimeoutMs: 1,
      commitIntervalMs: 1,
    });
    expect(asked).toBe(3);
    expect(onAnswer.mock.calls).toEqual([[true]]);
  });

  it('does not ask a port that has answered, and shows it', async () => {
    const fetchImpl = vi.fn();
    const { host, frames } = makeHost({ fetchImpl, answered: true });
    expect(await runPreviewFrameWarmup('/preview/5173/', host)).toBe('live');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(frames.at(-1)?.src).toBe('/preview/5173/');
  });

  it('recreates the iframe BEFORE navigation and navigates only the fresh frame', async () => {
    const { host, log, frames } = makeHost();
    await expect(runPreviewFrameWarmup('/preview/5174/', host)).resolves.toBe('live');
    // Remount precedes the src write, so the SW controls the new document.
    expect(log).toEqual(['remount', 'src:/preview/5174/']);
    expect(frames).toHaveLength(2);
    expect(frames[0]?.srcWrites).toEqual([]); // pre-remount frame never navigated
    expect(frames[1]?.srcWrites).toEqual(['/preview/5174/']);
  });

  it('wires the fresh frame load event to the commit-check wake', async () => {
    const { host, frames } = makeHost();
    await expect(runPreviewFrameWarmup('/preview/3000/', host)).resolves.toBe('live');
    const fresh = frames.at(-1);
    expect(fresh?.onLoad).toBeTypeOf('function');
    fresh?.onLoad?.();
    expect(host.fireWake).toHaveBeenCalled();
  });

  it('a load of a frame whose run is over does not wake the next run', async () => {
    let alive = true;
    const { host, frames } = makeHost({ isAlive: () => alive });
    await expect(runPreviewFrameWarmup('/preview/3000/', host)).resolves.toBe('live');
    alive = false; // another port is chosen: the frame stays until that one answers
    vi.mocked(host.fireWake).mockClear();
    frames.at(-1)?.onLoad?.();
    expect(host.fireWake).not.toHaveBeenCalled();
  });

  it('a run cancelled during remount never writes src into the fresh frame', async () => {
    let alive = true;
    const { host, frames } = makeHost({ isAlive: () => alive });
    const remount = host.remountFrame;
    const cancellingHost: PreviewFrameHost = {
      ...host,
      remountFrame: () => {
        remount();
        alive = false; // component unmounted mid-navigation
      },
    };
    await expect(runPreviewFrameWarmup('/preview/3000/', cancellingHost)).resolves.toBe(
      'cancelled',
    );
    expect(frames.at(-1)?.srcWrites).toEqual([]);
  });

  it('[fault: false-fallback] navigates the iframe immediately on real upstream 403 and guest-spoofed 503', async () => {
    const token = 'proven-sw-nonce';
    const controller = {
      postMessage(message: unknown, transfer: Transferable[]) {
        if ((message as { type?: string })?.type !== SW_PING) return;
        (transfer[0] as MessagePort | undefined)?.postMessage({
          type: SW_PONG,
          from: 'service-worker',
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          transportErrorToken: token,
        });
      },
    };
    recordSwTransportErrorToken(controller, token, '/preview/');
    const serviceWorker: SwTokenContainer = { controller };
    for (const resp of [
      () =>
        new Response('Blocked request. This host ("evil.example") is not allowed.', {
          status: 403,
          statusText: 'Forbidden',
          headers: { 'content-type': 'text/plain' },
        }),
      () =>
        new Response('guest maintenance', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'bridge' },
        }),
    ]) {
      let probes = 0;
      const { host, frames } = makeHost({
        serviceWorker,
        fetchImpl: async () => {
          probes += 1;
          return resp();
        },
      });
      await expect(
        runPreviewFrameWarmup('/preview/5174/', host, {
          warmupTimeoutMs: 1_000,
          warmupIntervalMs: 50,
          probeTimeoutMs: 500,
          commitTimeoutMs: 500,
          commitIntervalMs: 50,
        }),
      ).resolves.toBe('live');
      expect(probes).toBe(1);
      expect(frames.at(-1)?.srcWrites).toEqual(['/preview/5174/']);
    }
  });

  it('[fault: provenance-lie] keeps polling to unreachable on SW 503, SW idle-restart token rotation, and status 0', async () => {
    let activeToken = 'proven-sw-nonce-1';
    const controller = {
      postMessage(message: unknown, transfer: Transferable[]) {
        if ((message as { type?: string })?.type !== SW_PING) return;
        (transfer[0] as MessagePort | undefined)?.postMessage({
          type: SW_PONG,
          from: 'service-worker',
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          transportErrorToken: activeToken,
        });
      },
    };
    recordSwTransportErrorToken(controller, activeToken, '/preview/');
    const serviceWorker: SwTokenContainer = { controller };

    for (const resp of [
      () =>
        new Response('No client to serve preview port 5174', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'proven-sw-nonce-1' },
        }),
      () => {
        // Simulate SW idle-thread restart rotating the token under the exact same controller.
        activeToken = 'proven-sw-nonce-2';
        return new Response('No client to serve preview port 5174', {
          status: 503,
          headers: { [PREVIEW_TRANSPORT_ERROR_HEADER]: 'proven-sw-nonce-2' },
        });
      },
      () => Response.error(),
    ]) {
      let probes = 0;
      const { host, frames } = makeHost({
        serviceWorker,
        fetchImpl: async () => {
          probes += 1;
          return resp();
        },
      });
      await expect(
        phaseOf('/preview/5174/', host, {
          warmupTimeoutMs: 80,
          warmupIntervalMs: 15,
          probeTimeoutMs: 50,
          commitTimeoutMs: 50,
          commitIntervalMs: 15,
        }),
      ).resolves.toBe('unreachable');
      expect(probes).toBeGreaterThan(1);
      expect(frames.at(-1)?.srcWrites).toEqual([]);
    }
  });

  it('a server that first answers after the limit is shown, on real timers', async () => {
    let answers = false;
    const { host, frames } = makeHost({
      fetchImpl: async () => (answers ? new Response('ok') : Response.error()),
      late: vi.fn(() => {
        expect(frames.at(-1)?.srcWrites).toEqual([]);
        answers = true;
      }),
    });
    await expect(
      runPreviewFrameWarmup('/preview/5174/', host, {
        warmupTimeoutMs: 80,
        warmupIntervalMs: 15,
        probeTimeoutMs: 50,
        commitTimeoutMs: 50,
        commitIntervalMs: 15,
      }),
    ).resolves.toBe('live');
    expect(vi.mocked(host.late).mock.calls).toEqual([['unreachable'], ['error']]);
    expect(frames.at(-1)?.srcWrites).toEqual(['/preview/5174/']);
  });

  it('[fault: provenance-lie] rejects controllers advertising a wrong previewPrefix (both cached and refreshed)', async () => {
    // 1. Cached controller with wrong prefix `/other/` triggers refresh which also advertises `/other/` -> unreachable.
    const cachedWrong = {
      pings: 0,
      postMessage(message: unknown, transfer: Transferable[]) {
        if ((message as { type?: string })?.type !== SW_PING) return;
        this.pings += 1;
        (transfer[0] as MessagePort | undefined)?.postMessage({
          type: SW_PONG,
          from: 'service-worker',
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          previewPrefix: '/other/',
          transportErrorToken: 'token-other-1',
        });
      },
    };
    recordSwTransportErrorToken(cachedWrong, 'token-other-1', '/other/');

    // 2. Uncached controller whose refresh PONG advertises `/other/` -> unreachable.
    const refreshedWrong = {
      pings: 0,
      postMessage(message: unknown, transfer: Transferable[]) {
        if ((message as { type?: string })?.type !== SW_PING) return;
        this.pings += 1;
        (transfer[0] as MessagePort | undefined)?.postMessage({
          type: SW_PONG,
          from: 'service-worker',
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          previewPrefix: '/other/',
          transportErrorToken: 'token-other-2',
        });
      },
    };

    for (const controller of [cachedWrong, refreshedWrong]) {
      let probes = 0;
      const { host, frames } = makeHost({
        serviceWorker: { controller },
        fetchImpl: async () => {
          probes += 1;
          return new Response('ok', { status: 200 });
        },
      });
      await expect(
        phaseOf('/preview/5173/', host, {
          warmupTimeoutMs: 80,
          warmupIntervalMs: 15,
          probeTimeoutMs: 50,
          commitTimeoutMs: 50,
          commitIntervalMs: 15,
        }),
      ).resolves.toBe('unreachable');
      expect(probes).toBeGreaterThan(1);
      expect(controller.pings).toBeGreaterThan(1);
      expect(frames.at(-1)?.srcWrites).toEqual([]);
    }
  });

  it('extracts multi-segment numeric prefixes cleanly (e.g. /sandbox/42/p/5173/)', async () => {
    expect(previewPrefixFromUrl('/sandbox/42/p/5173/')).toBe('/sandbox/42/p/');
    expect(previewPrefixFromUrl('/sandbox/42/p/5173/sub/99', 5173)).toBe('/sandbox/42/p/');
    expect(previewPrefixFromUrl('/sandbox/5173/p/5173/', 5173)).toBe('/sandbox/5173/p/');
    expect(previewPrefixFromUrl('/sandbox/51734/p/5173/sub', 5173)).toBe('/sandbox/51734/p/');

    const controller = {
      postMessage(message: unknown, transfer: Transferable[]) {
        if ((message as { type?: string })?.type !== SW_PING) return;
        (transfer[0] as MessagePort | undefined)?.postMessage({
          type: SW_PONG,
          from: 'service-worker',
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          previewPrefix: '/sandbox/42/p/',
          transportErrorToken: 'token-sandbox',
        });
      },
    };
    const { host, frames } = makeHost({
      serviceWorker: { controller },
      fetchImpl: async () => new Response('ok', { status: 200 }),
    });
    await expect(
      runPreviewFrameWarmup('/sandbox/42/p/5173/', host, {
        warmupTimeoutMs: 500,
        warmupIntervalMs: 15,
        probeTimeoutMs: 200,
        commitTimeoutMs: 200,
        commitIntervalMs: 15,
      }),
    ).resolves.toBe('live');
    expect(frames.at(-1)?.srcWrites).toEqual(['/sandbox/42/p/5173/']);
  });
});
