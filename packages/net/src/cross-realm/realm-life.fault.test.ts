import { afterEach, describe, expect, it, vi } from 'vitest';

/** Chromium's word for a lock it granted while a debugger had the page paused, in a frame's `open()`. */
const PAUSED = "Failed to execute 'open' on 'Window': The provided callback is no longer runnable.";

/** Each lock is refused the first `times` it is granted. A module of its own: a realm holds its lock once. */
async function refusing(error: Error, times = 1) {
  const refused = new Map<string, number>();
  const real = navigator.locks.request.bind(navigator.locks) as (
    ...args: unknown[]
  ) => Promise<unknown>;
  vi.spyOn(navigator.locks, 'request').mockImplementation(((...args: unknown[]) => {
    const name = String(args[0]);
    const granted = args.pop() as (lock: Lock | null) => unknown;
    return real(...args, (lock: Lock | null) => {
      const before = refused.get(name) ?? 0;
      if (before === times) return granted(lock);
      refused.set(name, before + 1);
      return Promise.reject(error);
    });
  }) as typeof navigator.locks.request);
  vi.resetModules();
  return { life: await import('./realm-life.ts'), refused };
}

afterEach(() => vi.restoreAllMocks());

describe('a lock refused as it was granted: a debugger had the page paused', () => {
  // Each asks for a lock of its own: a refusal another request met is not this one's.
  it('is asked for again: the realm is held, a channel is held', async () => {
    const { life, refused } = await refusing(new Error(PAUSED), 2);
    await life.holdRealm();
    expect(life.realmIsHeld).toBe(true);
    const release = life.holdChannel('fault:held');
    // The lock is listed as held while it is refused too.
    await vi.waitFor(() => expect(refused.get('fault:held')).toBe(2));
    await vi.waitFor(async () => {
      const { held } = await navigator.locks.query();
      expect(held?.map(({ name }) => name)).toContain('fault:held');
    });
    release();
  });

  it('is asked for again: who answers on a channel is told at the first call', async () => {
    const { life } = await refusing(new Error(PAUSED), 2);
    expect(await life.channelHeld('fault:seen')).toBe(false);
  });

  it('is asked for again: a realm’s end is told', async () => {
    const { life } = await refusing(new Error(PAUSED), 2);
    await new Promise<void>((resolve) =>
      life.onRealmDeath('gone', new AbortController().signal, resolve),
    );
  });

  it('is asked for again under a fake clock of the program', async () => {
    const { life } = await refusing(new Error(PAUSED));
    vi.useFakeTimers();
    try {
      expect(await life.channelHeld('fault:clock')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a port’s: `listen` has it, and is not told twice', async () => {
    const { life } = await refusing(new Error(PAUSED));
    const taken = vi.fn();
    life.takePortLock(4391, new AbortController().signal, taken);
    await vi.waitFor(() => expect(taken).toHaveBeenCalled());
    expect(await life.portHolder(4391, false)).toBe(1);
    life.leavePortLock(4391);
    await vi.waitFor(async () => expect(await life.portHolder(4391, false)).toBe(0));
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it('is not asked for again once its wait is over', async () => {
    vi.useFakeTimers();
    try {
      const { life } = await refusing(new Error(PAUSED), Number.POSITIVE_INFINITY);
      const { mock } = vi.mocked(navigator.locks.request);
      const over = new AbortController();
      const taken = vi.fn();
      life.takePortLock(4392, over.signal, taken);
      await vi.waitFor(() => expect(mock.calls.length).toBeGreaterThan(1));
      over.abort();
      await vi.waitFor(() =>
        expect(mock.settledResults.at(-1)?.value).toMatchObject({ name: 'AbortError' }),
      );
      const asked = mock.calls.length;
      await vi.advanceTimersByTimeAsync(10);
      expect(mock.calls.length).toBe(asked);
      expect(taken).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a lock refused for another reason', () => {
  it('fails its request with that error, and the next request asks again', async () => {
    const { life } = await refusing(new Error('no'));
    await expect(life.channelHeld('fault:other')).rejects.toThrow('no');
    await expect(life.holdRealm()).rejects.toThrow('no');
    await life.holdRealm();
    expect(life.realmIsHeld).toBe(true);
  });
});
