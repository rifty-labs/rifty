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
  it('is asked for again: the realm is held, a channel is held and seen, its end is told', async () => {
    const { life, refused } = await refusing(new Error(PAUSED), 2);
    await life.holdRealm();
    expect(life.realmIsHeld).toBe(true);
    const name = `${life.REALM_LOCK_PREFIX}paused`;
    const release = life.holdChannel(name);
    await vi.waitFor(async () => expect(await life.channelHeld(name)).toBe(true));
    const died = new Promise<void>((resolve) =>
      life.onRealmDeath('paused', new AbortController().signal, resolve),
    );
    release();
    await died;
    expect([...refused.values()]).toEqual([2, 2]);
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
    const { life } = await refusing(new Error(PAUSED), Number.POSITIVE_INFINITY);
    const over = new AbortController();
    const taken = vi.fn();
    life.takePortLock(4392, over.signal, taken);
    await vi.waitFor(() =>
      expect(vi.mocked(navigator.locks.request).mock.calls.length).toBeGreaterThan(1),
    );
    over.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const asked = vi.mocked(navigator.locks.request).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(vi.mocked(navigator.locks.request).mock.calls.length).toBe(asked);
    expect(taken).not.toHaveBeenCalled();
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
