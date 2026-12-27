import { afterEach, beforeEach, expect, it } from 'vitest';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { resetSyncMirror, syncMirror } from './fs-sync-mirror.ts';
import { watch } from './fs-watch.ts';
import { captureTimerBoundary, clearInterval, clearTimersSince, setInterval } from './timers.ts';

const host = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
let boundary: number;

beforeEach(() => {
  Object.assign(globalThis, { setInterval, clearInterval });
  boundary = captureTimerBoundary();
  for (const path of ['/a', '/b']) syncMirror().writeFileSync(path, new Uint8Array(1));
});

afterEach(() => {
  clearTimersSince(boundary);
  Object.assign(globalThis, host);
  resetSyncMirror();
});

it('aborting one watcher releases only its own hold, even with repeated ref changes', () => {
  const controller = new AbortController();
  const a = watch('/a', { persistent: false });
  const b = watch('/b', { signal: controller.signal });
  const other = watch('/a', { interval: 1000 });
  expect(activeRefs()).toBe(2);
  b.ref().ref();
  a.unref().unref();
  expect(activeRefs()).toBe(2);
  controller.abort();
  b.close();
  b.unref().ref();
  expect(activeRefs()).toBe(1);
  const proxy = new Proxy(a, {});
  proxy.ref().ref();
  expect(activeRefs()).toBe(2);
  a.unref();
  expect(activeRefs()).toBe(1);
  other.close();
  a.close();
  expect(activeRefs()).toBe(0);
});

it('retiring an overlapping scope leaves the original poll and its watchers alive', () => {
  const outer = watch('/a');
  const inner = captureTimerBoundary();
  const first = watch('/a', { persistent: false });
  const second = watch('/b').on('change', () => {});
  expect(activeRefs()).toBe(2);
  clearTimersSince(inner);
  expect(second.listenerCount('change')).toBe(0);
  first.ref();
  second.unref().ref();
  expect(activeRefs()).toBe(1);
  outer.unref();
  expect(activeRefs()).toBe(0);
  outer.ref();
  expect(activeRefs()).toBe(1);
  outer.close();
  expect(activeRefs()).toBe(0);
});

it.each([2, 4096])('only the last ref among %i watchers holds the poll', (count) => {
  const watchers = Array.from({ length: count }, (_, i) =>
    watch(i % 2 ? '/a' : '/b', { persistent: false }),
  );
  const aborted = watch('/a', { signal: AbortSignal.abort() });
  aborted.ref();
  expect(activeRefs()).toBe(0);
  for (const watcher of watchers) watcher.ref().ref();
  const last = watchers.pop()!;
  for (const watcher of watchers) watcher.unref().unref();
  expect(activeRefs()).toBe(1);
  last.close();
  expect(activeRefs()).toBe(0);
  for (const watcher of watchers) watcher.close();
});
