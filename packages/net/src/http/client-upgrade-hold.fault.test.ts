/** What holds a process whose only line is a WebSocket client, while its code comes over the network. */
import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';

const release: (() => void)[] = [];
afterEach(() => {
  for (const done of release.splice(0)) done();
  vi.unstubAllGlobals();
});

/** A browser answers for a lock in later turns, Node 24 in the same one. */
function slowLocks(): void {
  const { locks } = navigator;
  const request = locks.request.bind(locks) as (...args: unknown[]) => Promise<unknown>;
  vi.stubGlobal('navigator', {
    locks: {
      async request(...args: unknown[]) {
        for (let i = 0; i < 5; i++) await turn();
        return request(...args);
      },
    },
  });
}

/** Each turn from the call on until the socket is there: whether a timer or a handle held the process. */
async function heldTurns(port: number | undefined): Promise<readonly boolean[]> {
  vi.resetModules();
  slowLocks();
  let arrive = (): void => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const asked = vi.fn();
  let isOpen = false;
  vi.doMock('./client-upgrade-file.ts', async (real) => {
    asked();
    await arrived;
    const file = (await real()) as typeof import('./client-upgrade-file.ts');
    const opening = () => {
      isOpen = true;
      return { socket: { destroy() {} }, cleanup() {} };
    };
    return {
      ...file,
      clientUpgrades: () => ({
        openWebSocketClientUpgrade: opening,
        openNativeWebSocketClientUpgrade: opening,
      }),
    };
  });
  const { keepTimers } = await import('@riftydev/io/internal/timers');
  const timers = new Set<unknown>();
  keepTimers({
    setTimeout: ((run: () => void, ms?: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        run();
      }, ms);
      timers.add(timer);
      return timer;
    }) as unknown as typeof setTimeout,
    clearTimeout: ((timer: never) => {
      timers.delete(timer);
      clearTimeout(timer);
    }) as typeof clearTimeout,
    setInterval,
    clearInterval,
  });
  release.push(() => keepTimers(undefined));
  const { openUpgrade } = await import('./open-upgrade.ts');
  const { portsHoldLoop } = await import('../registry.ts');
  if (port !== undefined) {
    const { holdChannel } = await import('../cross-realm/realm-life.ts');
    release.push(holdChannel(`rifty:port:${port}`));
  }
  const turns: boolean[] = [];
  let waited = 0;
  void openUpgrade(port, {
    url: `http://127.0.0.1:${port ?? 80}/`,
    target: '/',
    address: '127.0.0.1',
    headers: {},
    method: 'GET',
    sent: [],
    signal: new AbortController().signal,
    onUpgrade() {},
    onFailure() {},
  });
  while (!isOpen) {
    turns.push(timers.size > 0 || portsHoldLoop());
    await turn();
    if (asked.mock.calls.length > 0 && ++waited === 20) arrive();
    if (turns.length > 400_000) throw new Error('never opened');
  }
  expect(timers.size).toBe(0);
  return turns;
}

it.each([
  ['a server of another process', 6311],
  ['outside', undefined],
])('is held from the call until the socket is there: %s', async (_, port) => {
  const turns = await heldTurns(port);
  expect(turns.length).toBeGreaterThan(20);
  expect(turns.lastIndexOf(false)).toBe(-1);
});
