import { afterEach, describe, expect, it, vi } from 'vitest';
import { drainByteStreamBounded, fetchAssetBytesBounded } from './bounded-asset-fetch.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('bounded static-asset acquisition — unbounded-read fault tier', () => {
  it('rejects a stalled header phase and aborts the fetch', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const read = fetchAssetBytesBounded('/asset', {
      label: 'fixture asset',
      headerTimeoutMs: 25,
      fetchImpl: (_url, init) => {
        signal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      },
    });
    read.catch(() => {});
    await vi.advanceTimersByTimeAsync(26);
    await expect(read).rejects.toThrow('fixture asset: no response headers for 25ms');
    expect(signal?.aborted).toBe(true);
  });

  it('keeps caller cancellation connected until the body settles', async () => {
    const stop = new AbortController();
    const read = fetchAssetBytesBounded('/asset', {
      label: 'npm image',
      signal: stop.signal,
      fetchImpl: async (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const signal = init?.signal;
              signal?.addEventListener('abort', () => controller.error(signal.reason), {
                once: true,
              });
              controller.enqueue(new Uint8Array([1]));
              controller.enqueue(new Uint8Array([2]));
              controller.close();
            },
          }),
        ),
      onProgress: () => stop.abort(new Error('command stopped')),
    });
    await expect(read).rejects.toThrow('command stopped');
  });

  it('rejects a body that stops making progress', async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
      },
    });
    const read = drainByteStreamBounded(stream, {
      label: 'fixture asset',
      stallTimeoutMs: 25,
      maxBytes: 10,
    });
    read.catch(() => {});
    await vi.advanceTimersByTimeAsync(26);
    await expect(read).rejects.toThrow('fixture asset: no body progress for 25ms');
  });

  it('rejects declared and streamed bodies beyond the byte cap', async () => {
    await expect(
      fetchAssetBytesBounded('/asset', {
        label: 'declared asset',
        maxBytes: 3,
        fetchImpl: async () => new Response(null, { headers: { 'content-length': '4' } }),
      }),
    ).rejects.toThrow('declared asset: body exceeded 3 bytes');

    await expect(
      drainByteStreamBounded(
        new Blob([new Uint8Array([1, 2, 3, 4])]).stream() as ReadableStream<Uint8Array>,
        { label: 'streamed asset', maxBytes: 3 },
      ),
    ).rejects.toThrow('streamed asset: body exceeded 3 bytes');
  });

  it('does not let stalled cancellation hide a bounded stream failure', async () => {
    let announceCancellation!: () => void;
    const cancellationStarted = new Promise<void>((resolve) => {
      announceCancellation = resolve;
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
      },
      cancel() {
        announceCancellation();
        return new Promise<void>(() => {});
      },
    });
    const read = drainByteStreamBounded(stream, {
      label: 'cancellation asset',
      maxBytes: 1,
    });
    let outcome: unknown = 'pending';
    void read.catch((error: unknown) => {
      outcome = error;
    });

    await cancellationStarted;
    await Promise.resolve();
    expect(outcome).toBeInstanceOf(Error);
    await expect(read).rejects.toThrow('cancellation asset: body exceeded 1 bytes');
  });

  // ADR-0620: the no-COI owner installs Node's timers while a snapshot downloads. Their clearTimeout
  // knows only its own handles; a timer armed before must still be cleared, and none left behind.
  it.each([
    ['while it waits for headers', 'headers'],
    ['between two body reads', 'body'],
  ] as const)('a realm that installs other timers %s clears none of ours', async (_, at) => {
    vi.useFakeTimers();
    const host = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    const installGuestTimers = () => {
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => ({
        handle: host.set(run, ms),
      })) as unknown as typeof setTimeout);
      vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((timer: unknown) => {
        if (typeof timer === 'object' && timer !== null && 'handle' in timer)
          host.clear(timer.handle as ReturnType<typeof setTimeout>);
      }) as typeof clearTimeout);
    };
    let respond!: (response: Response) => void;
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let signal: AbortSignal | undefined;
    const read = fetchAssetBytesBounded('/asset', {
      label: 'snapshot',
      headerTimeoutMs: 25,
      stallTimeoutMs: 25,
      fetchImpl: (_url, init) => {
        signal = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => {
          respond = resolve;
        });
      },
    });
    read.catch(() => {});
    if (at === 'headers') installGuestTimers();
    respond(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
            // As a real fetch: an abort errors the body.
            signal?.addEventListener('abort', () => controller.error(signal?.reason));
          },
        }),
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    if (at === 'body') installGuestTimers();
    body.enqueue(new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(10);
    body.enqueue(new Uint8Array([2]));
    await vi.advanceTimersByTimeAsync(10);
    body.close();

    expect([...(await read)]).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
    // One left armed would abort the fetch after its body was read.
    await vi.advanceTimersByTimeAsync(30);
    expect(signal?.aborted).toBe(false);
  });

  it('concatenates a bounded progressing body exactly', async () => {
    const bytes = await fetchAssetBytesBounded('/asset', {
      label: 'fixture asset',
      maxBytes: 4,
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4])),
    });
    expect([...bytes]).toEqual([1, 2, 3, 4]);
  });
});
