import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSyncMirror, syncMirror } from './fs-sync-mirror.ts';
import { watch } from './fs-watch.ts';
import { createTimerScope } from './timers.ts';

describe('fs.watch burst delivery faults', () => {
  const names = ['a', 'b', 'c'];
  function removeAll() {
    for (const name of names) syncMirror().rmSync(`/dir/${name}`, {});
  }

  beforeEach(() => {
    syncMirror().mkdirSync('/dir', {});
    for (const name of names) syncMirror().writeFileSync(`/dir/${name}`, new Uint8Array());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetSyncMirror();
  });

  it('a reentrant continuation consumes only the remaining names', () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const watcher = watch('/dir', { interval: 50 }, (_, name) => {
      seen.push(String(name));
      if (seen.length === 1) {
        vi.advanceTimersByTime(10);
        seen.push('returned');
      }
    });
    try {
      removeAll();
      vi.advanceTimersByTime(100);
      expect(seen).toEqual(['a', 'b', 'c', 'returned']);
    } finally {
      watcher.close();
    }
  });

  it('retiring the timer scope during a listener stops the burst', async () => {
    const scope = createTimerScope();
    vi.stubGlobal('setInterval', scope.setInterval);
    vi.stubGlobal('clearInterval', scope.clearInterval);
    const seen: string[] = [];
    try {
      await new Promise<void>((resolve) => {
        const watcher = watch('/dir', { interval: 4 }, (_, name) => {
          seen.push(String(name));
          scope.retire();
          watcher.on('change', () => seen.push('after disposal'));
          setImmediate(resolve);
        });
        removeAll();
      });
      expect(seen).toEqual(['a']);
    } finally {
      scope.retire();
    }
  });
});
