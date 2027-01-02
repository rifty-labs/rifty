import { keepTimers } from '@riftydev/io/internal';
import { OpfsFsSync } from '@riftydev/vfs';
import { countWrites, setWriteCount } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeRefs, resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { createNoCoiChildSyncApi } from '../ipc/no-coi-child-transport.ts';
import { Stats } from './fs-stats.ts';
import { MemoryFsSync, resetSyncMirror, setSyncMirror, syncMirror } from './fs-sync-mirror.ts';
import { FSWatcher, unwatchFile, watch, watchFile } from './fs-watch.ts';
import { statSync } from './fs.ts';
import { installTimerGlobals } from './timers.ts';

afterEach(() => {
  keepTimers(undefined);
  resetKeepalive();
});

describe('FSWatcher ref/unref drive the keepalive refcount via the poll timer', () => {
  it('unref() opts the active watcher out of keepalive; ref() opts back in', () => {
    const original = {
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    };
    try {
      installTimerGlobals();
      const watcher = new FSWatcher();
      watcher._start({ take: () => [] }, 1000);

      // The poll setInterval is keepalive-counted (an active watcher holds the realm).
      expect(activeRefs()).toBe(1);

      // unref() must release it (Node parity) — not a no-op stub that lies.
      expect(watcher.unref()).toBe(watcher);
      expect(activeRefs()).toBe(0);

      expect(watcher.ref()).toBe(watcher);
      expect(activeRefs()).toBe(1);

      watcher.close();
      expect(activeRefs()).toBe(0);
    } finally {
      globalThis.setInterval = original.setInterval;
      globalThis.clearInterval = original.clearInterval;
    }
  });
});

describe('fs.watch options honesty (review 2026-07-05)', () => {
  afterEach(() => resetSyncMirror());

  it('persistent:false unrefs the poll timer instead of silently ignoring the field', () => {
    const original = {
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    };
    try {
      installTimerGlobals();
      syncMirror().mkdirSync('/w', { recursive: true });
      const persistent = watch('/w', { interval: 1000 }, () => {});
      expect(activeRefs()).toBe(1);
      persistent.close();
      const transient = watch('/w', { interval: 1000, persistent: false }, () => {});
      expect(activeRefs()).toBe(0);
      transient.close();
    } finally {
      globalThis.setInterval = original.setInterval;
      globalThis.clearInterval = original.clearInterval;
    }
  });

  it("encoding:'buffer' is a loud gap, not a silently-utf8 string", () => {
    // The gap fires only where Node would SUCCEED — so the target must exist.
    syncMirror().mkdirSync('/w', { recursive: true });
    expect(() => watch('/w', { encoding: 'buffer' }, () => {})).toThrow(/Not implemented/);
    expect(() => watch('/w', 'buffer', () => {})).toThrow(/Not implemented/);
  });

  it('a missing target is ENOENT/watch even with a rifty-unsupported encoding', () => {
    // Node: 'buffer' is a VALID encoding, so the missing target decides —
    // ENOENT, syscall 'watch' (probed v24). The NotImplementedError gap must
    // not shadow Node's error path (observable-order axis).
    const err = (() => {
      try {
        watch('/missing-dir', { encoding: 'buffer' }, () => {});
      } catch (e) {
        return e as NodeJS.ErrnoException;
      }
      throw new Error('expected throw');
    })();
    expect(err.code).toBe('ENOENT');
    expect(err.syscall).toBe('watch');
  });

  it('an invalid encoding VALUE is rejected before target existence (Node order)', () => {
    // Node: assertEncoding runs in option parsing — ERR_INVALID_ARG_VALUE for
    // 'bogus' even when the target is missing (probed v24).
    for (const target of ['/w-exists', '/w-missing']) {
      if (target === '/w-exists') syncMirror().mkdirSync(target, { recursive: true });
      const err = (() => {
        try {
          watch(target, { encoding: 'bogus' }, () => {});
        } catch (e) {
          return e as { code?: string; message?: string };
        }
        throw new Error('expected throw');
      })();
      expect(err.code).toBe('ERR_INVALID_ARG_VALUE');
      expect(err.message).toContain("invalid encoding. Received 'bogus'");
    }
  });

  it('rejects invalid watch overloads synchronously like Node', () => {
    syncMirror().mkdirSync('/w', { recursive: true });
    expect(() => watch('/w', 123 as never)).toThrow(/options.*string or object/);
    expect(() => watch('/w', {}, 'not-a-listener' as never)).toThrow(/listener.*function/);
    expect(() => watch('/w', 'utf8', 'not-a-listener' as never)).toThrow(/listener.*function/);
  });

  it('watch(path, null, listener) is accepted as default options (Node parity)', () => {
    syncMirror().mkdirSync('/w', { recursive: true });
    const watcher = watch('/w', null as never, () => {});
    expect(watcher).toBeInstanceOf(FSWatcher);
    watcher.close();
  });

  it('pre-aborted signal still lets callers observe close after construction', async () => {
    syncMirror().writeFileSync('/aborted.txt', new TextEncoder().encode('x'));
    const controller = new AbortController();
    controller.abort();
    const watcher = watch('/aborted.txt', { signal: controller.signal });
    const events: string[] = [];
    watcher.on('close', () => events.push('close'));
    expect(events).toEqual([]);
    await Promise.resolve();
    expect(events).toEqual(['close']);
  });
});

describe('fs.watch recursive semantics (review 2026-07-05)', () => {
  beforeEach(() => {
    resetSyncMirror();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetSyncMirror();
  });

  const enc = new TextEncoder();

  function seed(): void {
    const fs = syncMirror();
    fs.mkdirSync('/workspace/src/components', { recursive: true });
    fs.writeFileSync('/workspace/top.txt', enc.encode('t'));
    fs.writeFileSync('/workspace/src/components/Button.tsx', enc.encode('b'));
  }

  it('recursive:true reports nested creation and modification with the RELATIVE subpath', () => {
    seed();
    const events: Array<[string, string | null]> = [];
    const watcher = watch('/workspace', { recursive: true, interval: 50 }, (ev, name) =>
      events.push([ev, name]),
    );
    syncMirror().writeFileSync('/workspace/src/components/New.tsx', enc.encode('n'));
    vi.advanceTimersByTime(60);
    expect(events).toContainEqual(['rename', 'src/components/New.tsx']);

    events.length = 0;
    syncMirror().writeFileSync('/workspace/src/components/Button.tsx', enc.encode('bb'));
    vi.advanceTimersByTime(60);
    expect(events).toContainEqual(['change', 'src/components/Button.tsx']);
    watcher.close();
  });

  it('default (non-recursive, Node parity) sees direct children only', () => {
    seed();
    const events: Array<[string, string | null]> = [];
    const watcher = watch('/workspace', { interval: 50 }, (ev, name) => events.push([ev, name]));
    syncMirror().writeFileSync('/workspace/src/components/New.tsx', enc.encode('n'));
    syncMirror().writeFileSync('/workspace/direct.txt', enc.encode('d'));
    vi.advanceTimersByTime(60);
    expect(events).toContainEqual(['rename', 'direct.txt']);
    expect(events.some(([, name]) => name?.includes('New.tsx'))).toBe(false);
    watcher.close();
  });

  it('recursive deletion of a nested file is reported', () => {
    seed();
    const events: Array<[string, string | null]> = [];
    const watcher = watch('/workspace', { recursive: true, interval: 50 }, (ev, name) =>
      events.push([ev, name]),
    );
    syncMirror().rmSync('/workspace/src/components/Button.tsx', {});
    vi.advanceTimersByTime(60);
    expect(events).toContainEqual(['rename', 'src/components/Button.tsx']);
    watcher.close();
  });
});

// Node 24 on Linux: an entry made or removed in a subdirectory is no event of the subdirectory's own.
describe.each([
  ['MemoryFsSync', () => new MemoryFsSync()],
  [
    'OpfsFsSync',
    () => new OpfsFsSync({ kind: 'directory', name: '' } as unknown as FileSystemDirectoryHandle),
  ],
])('fs.watch over %s: a change in a subdirectory', (_name, make) => {
  beforeEach(() => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
    vi.useFakeTimers();
    const fs = make();
    fs.mkdirSync('/w/sub', { recursive: true });
    fs.writeFileSync('/w/sub/old', new Uint8Array(1));
    setSyncMirror(fs);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetSyncMirror();
  });

  it.each([
    [false, []],
    [true, ['rename sub/new', 'rename sub/old']],
  ])('recursive: %s', (recursive, expected) => {
    const events: string[] = [];
    const watcher = watch('/w', { recursive, interval: 50 }, (event, name) =>
      events.push(`${event} ${name}`),
    );
    vi.advanceTimersByTime(60);
    syncMirror().writeFileSync('/w/sub/new', new Uint8Array(1));
    vi.advanceTimersByTime(60);
    syncMirror().rmSync('/w/sub/old', {});
    vi.advanceTimersByTime(60);
    expect(events).toEqual(expected);
    watcher.close();
  });
});

describe('fs.watchFile Stats truthfulness (review 2026-07-05)', () => {
  beforeEach(() => {
    resetSyncMirror();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetSyncMirror();
  });

  it('reports isDirectory()=true for a watched directory', () => {
    const fs = syncMirror();
    fs.mkdirSync('/some-dir', { recursive: true });
    const seen: Stats[] = [];
    watchFile('/some-dir', { interval: 50 }, (curr) => seen.push(curr));
    // Trigger a change so the listener fires: bump mtime via utimes.
    fs.utimes('/some-dir', 5_000, 5_000);
    vi.advanceTimersByTime(60);
    unwatchFile('/some-dir');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]?.isDirectory()).toBe(true);
    expect(seen[0]?.isFile()).toBe(false);
  });

  it('rejects an explicit undefined options slot like Node', () => {
    const fs = syncMirror();
    fs.writeFileSync('/undef.txt', new TextEncoder().encode('one'));
    expect(() => watchFile('/undef.txt', undefined, () => {})).toThrow(/listener.*function/);
  });

  it('accepts bigint like Node (listener shape: parity fs/stats-bigint)', () => {
    expect(() => watchFile('/some-dir', { interval: 50, bigint: true }, () => {})).not.toThrow();
    unwatchFile('/some-dir');
  });

  it('rejects non-number interval instead of letting setInterval coerce it', () => {
    expect(() => watchFile('/some-dir', { interval: '1' as never }, () => {})).toThrow(
      /interval.*number/,
    );
  });

  it('rejects out-of-range intervals with ERR_OUT_OF_RANGE and accepts 0 (Node uint32 rule)', () => {
    // Node validates interval as uint32 (probed v24): NaN/fractional/Infinity
    // → "must be an integer", negative → the range message; 0 is VALID. The
    // Parity: fs/watchfile-overloads.
    const codeOf = (interval: number): string | undefined => {
      try {
        watchFile('/some-dir', { interval }, () => {});
        unwatchFile('/some-dir');
      } catch (e) {
        return (e as { code?: string }).code;
      }
      return undefined;
    };
    for (const bad of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY, 4294967296]) {
      expect(codeOf(bad)).toBe('ERR_OUT_OF_RANGE');
    }
    expect(codeOf(0)).toBeUndefined();
    expect(() => watchFile('/x', { interval: 1.5 }, () => {})).toThrow(/must be an integer/);
    expect(() => watchFile('/x', { interval: -1 }, () => {})).toThrow(
      /must be >= 0 && <= 4294967295/,
    );
    expect(() => watchFile('/x', { interval: -1, bigint: true } as never, () => {})).toThrow(
      /out of range/,
    );
  });

  it('hands the listener the SAME Stats shape statSync returns, not a bespoke twin', () => {
    const fs = syncMirror();
    fs.writeFileSync('/real-stats.txt', new TextEncoder().encode('abc'));
    const seen: Stats[] = [];
    watchFile('/real-stats.txt', { interval: 50 }, (curr) => seen.push(curr));
    fs.utimes('/real-stats.txt', 7_000, 7_000);
    vi.advanceTimersByTime(60);
    unwatchFile('/real-stats.txt');
    const curr = seen[0];
    expect(curr).toBeInstanceOf(Stats);
    expect(curr?.mtime).toBeInstanceOf(Date);
    expect(curr?.mtimeMs).toBe(7_000);
    expect(curr?.size).toBe(3);
    expect(curr?.isFile()).toBe(true);
    expect(curr?.isSymbolicLink()).toBe(false);
  });
});

// Existence/kind transitions (review 2026-07-05 handoff #4). The clock is
// PINNED to epoch 0 so created entries get mtime=0/size=0 — the OPFS
// zero-stat shape that made a size/mtime-only comparison blind. Node truth:
// parity case fs/watchfile-transitions.
describe('fs.watchFile / fs.watch existence and kind transitions', () => {
  beforeEach(() => {
    resetSyncMirror();
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    resetSyncMirror();
  });

  it('missing target invokes the listener ONCE with all-zero curr and prev (Node ENOENT contract)', () => {
    const calls: Array<[Stats, Stats]> = [];
    watchFile('/ghost.txt', { interval: 50 }, (curr, prev) => calls.push([curr, prev]));
    vi.advanceTimersByTime(60);
    expect(calls.length).toBe(1);
    const [curr, prev] = calls[0] as [Stats, Stats];
    expect(curr.size).toBe(0);
    expect(curr.mtimeMs).toBe(0);
    expect(curr.mtime).toBeInstanceOf(Date);
    expect(curr.isFile()).toBe(false);
    expect(prev.size).toBe(0);
    // Still missing on later polls: no repeat calls.
    vi.advanceTimersByTime(200);
    expect(calls.length).toBe(1);
    unwatchFile('/ghost.txt');
  });

  it('missing→created fires even when the new file has size 0 and mtime 0', () => {
    const calls: Array<[Stats, Stats]> = [];
    watchFile('/late.txt', { interval: 50 }, (curr, prev) => calls.push([curr, prev]));
    vi.advanceTimersByTime(60); // the one-shot zeroed "missing" call
    calls.length = 0;
    syncMirror().writeFileSync('/late.txt', new Uint8Array());
    vi.advanceTimersByTime(60);
    expect(calls.length).toBe(1);
    expect((calls[0] as [Stats, Stats])[0].isFile()).toBe(true);
    unwatchFile('/late.txt');
  });

  it('file→directory swap with identical size and mtime is visible', () => {
    syncMirror().writeFileSync('/swap', new Uint8Array());
    const calls: Array<[Stats, Stats]> = [];
    watchFile('/swap', { interval: 50 }, (curr, prev) => calls.push([curr, prev]));
    syncMirror().rmSync('/swap', {});
    syncMirror().mkdirSync('/swap', {});
    vi.advanceTimersByTime(60);
    expect(calls.length).toBe(1);
    expect((calls[0] as [Stats, Stats])[0].isDirectory()).toBe(true);
    expect((calls[0] as [Stats, Stats])[1].isFile()).toBe(true);
    unwatchFile('/swap');
  });

  it('fs.watch reports a child file→directory swap as rename even with equal size/mtime', () => {
    const fs = syncMirror();
    fs.mkdirSync('/w', { recursive: true });
    fs.writeFileSync('/w/entry', new Uint8Array());
    const events: Array<[string, string | null]> = [];
    const watcher = watch('/w', { interval: 50 }, (ev, name) => events.push([ev, name]));
    fs.rmSync('/w/entry', {});
    fs.mkdirSync('/w/entry', {});
    vi.advanceTimersByTime(60);
    expect(events).toContainEqual(['rename', 'entry']);
    watcher.close();
  });
});

describe('fs.watch watchers of one process share a poll', () => {
  const setup = (paths: readonly string[]) => {
    vi.useFakeTimers();
    resetSyncMirror();
    syncMirror().mkdirSync('/w', { recursive: true });
    syncMirror().writeFileSync('/w/m', new Uint8Array(1));
    const seen: string[] = [];
    const watchers = paths.map((path) => {
      const watcher = watch(path, () => seen.push(path));
      vi.advanceTimersByTime(90);
      return watcher;
    });
    return { seen, watchers };
  };
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetSyncMirror();
  });

  it('one timer: files and directories every 250 ms, watched files alone halfway', () => {
    const { seen, watchers } = setup(['/w', '/w/m', '/w/m']);
    syncMirror().writeFileSync('/w/n', new Uint8Array(1));
    vi.advanceTimersByTime(1000);
    seen.length = 0;
    expect(vi.getTimerCount()).toBe(1);
    const lstat = vi.spyOn(syncMirror(), 'lstatSync');
    const stat = vi.spyOn(syncMirror(), 'statSync');
    const readdir = vi.spyOn(syncMirror(), 'readdirSync');
    vi.advanceTimersByTime(1000);
    const reads = lstat.mock.calls.map(([path]) => path);
    expect(reads.filter((path) => path === '/w/m')).toHaveLength(8);
    expect(reads.filter((path) => path === '/w/n')).toHaveLength(4);
    expect(readdir).toHaveBeenCalledTimes(4);
    expect(stat).not.toHaveBeenCalled();
    for (const watcher of watchers) watcher.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a write to a watched file reaches every watcher in one turn, halfway too', () => {
    const { seen, watchers } = setup(['/w', '/w/m', '/w/m']);
    for (let n = 2; n < 10; n++) {
      seen.length = 0;
      syncMirror().writeFileSync('/w/m', new Uint8Array(n));
      for (let ms = 0; seen.length === 0; ms++) {
        expect(ms).toBeLessThan(125);
        vi.advanceTimersByTime(1);
      }
      expect(seen).toEqual(['/w', '/w/m', '/w/m']);
      vi.advanceTimersByTime(n * 10);
    }
    for (const watcher of watchers) watcher.close();
  });

  it('a clock faked after the watch started holds no event back', () => {
    const { seen, watchers } = setup(['/w/m']);
    const { setImmediate } = globalThis;
    globalThis.setImmediate = (() => {}) as unknown as typeof setImmediate;
    syncMirror().writeFileSync('/w/m', new Uint8Array(2));
    vi.advanceTimersByTime(250);
    globalThis.setImmediate = setImmediate;
    expect(seen).toEqual(['/w/m']);
    watchers[0]!.close();
  });

  it('a closed watcher keeps no snapshot of its directory', () => {
    const [watcher] = setup(['/w']).watchers;
    watcher!.close();
    expect(watcher!._watched).toBeUndefined();
  });

  it('a watcher a listener adds reports no change it already read', () => {
    const { watchers } = setup(['/w', '/w/m']);
    const late: string[] = [];
    watchers[0]!.once('change', () => {
      syncMirror().writeFileSync('/w/m', new Uint8Array(3));
      watchers.push(watch('/w/m', () => late.push('late')));
    });
    syncMirror().writeFileSync('/w/m', new Uint8Array(2));
    vi.advanceTimersByTime(1000);
    expect(late).toEqual([]);
    for (const watcher of watchers) watcher.close();
  });

  it('holds the realm while one watcher of the poll does', () => {
    const original = {
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    };
    try {
      installTimerGlobals();
      const [a, b] = [new FSWatcher(), new FSWatcher()];
      a._start({ take: () => [] }, 1000);
      b._start({ take: () => [] }, 1000);
      a.unref();
      expect(activeRefs()).toBe(1);
      b.close();
      expect(activeRefs()).toBe(0);
      const late = new FSWatcher();
      late._start({ take: () => [] }, 1000);
      expect(activeRefs()).toBe(1);
      late.close();
      expect(activeRefs()).toBe(0);
      a.ref();
      expect(activeRefs()).toBe(1);
      a.close();
      expect(activeRefs()).toBe(0);
    } finally {
      Object.assign(globalThis, original);
    }
  });
});

describe('nothing was written: a poll reads nothing (ADR-0701)', () => {
  let reads = 0;
  let store: MemoryFsSync;
  beforeEach(() => {
    vi.useFakeTimers();
    store = new MemoryFsSync();
    store.mkdirSync('/w/deep', { recursive: true });
    store.writeFileSync('/w/deep/a.txt', new Uint8Array([1]));
    countWrites(store);
    for (const name of ['readdirSync', 'statSync', 'lstatSync'] as const) {
      const read = store[name].bind(store) as (path: string) => never;
      store[name] = (path: string) => {
        reads += 1;
        return read(path);
      };
    }
    setSyncMirror(store);
  });
  afterEach(() => {
    vi.useRealTimers();
    setWriteCount(() => null);
    resetSyncMirror();
  });

  it('fs.watch and fs.watchFile rest, and report the next write', () => {
    const seen: string[] = [];
    const tree = watch('/w', { recursive: true, interval: 100 }, (event, name) =>
      seen.push(`${event} ${name}`),
    );
    const file = watch('/w/deep/a.txt', { interval: 100 }, (event, name) =>
      seen.push(`own ${event} ${name}`),
    );
    watchFile('/w/deep/a.txt', { interval: 100 }, (curr) => seen.push(`size ${curr.size}`));
    vi.advanceTimersByTime(200);
    reads = 0;
    vi.advanceTimersByTime(10_000);
    expect(reads).toBe(0);
    expect(seen).toEqual([]);

    store.writeFileSync('/w/deep/a.txt', new Uint8Array([1, 2]));
    vi.advanceTimersByTime(101);
    expect(seen.sort()).toEqual(['change deep/a.txt', 'own change a.txt', 'size 2']);

    vi.advanceTimersByTime(200);
    reads = 0;
    vi.advanceTimersByTime(10_000);
    expect(reads).toBe(0);
    tree.close();
    file.close();
    unwatchFile('/w/deep/a.txt');
  });

  it('a write between the count and the look, or during the look, is reported', () => {
    const seen: string[] = [];
    const watcher = watch('/w', { recursive: true, interval: 100 }, (event, name) =>
      seen.push(`${event} ${name}`),
    );
    vi.advanceTimersByTime(200);

    const once = (path: string, byte: number) => {
      let due = true;
      return () => {
        if (due) store.writeFileSync(path, new Uint8Array([byte, byte]));
        due = false;
      };
    };
    // The poll has the number, its look has not begun.
    let count = 0;
    const between = once('/w/deep/a.txt', 2);
    setWriteCount(() => {
      const now = count;
      if (now > 0) between();
      return now;
    });
    const write = store.writeFileSync.bind(store);
    store.writeFileSync = (path, data) => {
      write(path, data);
      count += 1;
    };
    store.writeFileSync('/w/deep/b.txt', new Uint8Array([1]));
    vi.advanceTimersByTime(301);
    expect(seen.splice(0).sort()).toEqual(['change deep/a.txt', 'rename deep/b.txt']);

    // The look has read the file already.
    const during = once('/w/deep/a.txt', 3);
    const read = store.lstatSync.bind(store);
    store.lstatSync = (path) => {
      const stat = read(path);
      if (path === '/w/deep/a.txt') during();
      return stat;
    };
    store.writeFileSync('/w/deep/c.txt', new Uint8Array([1]));
    vi.advanceTimersByTime(301);
    expect(seen.sort()).toEqual(['change deep/a.txt', 'rename deep/c.txt']);
    watcher.close();
  });

  it('a count the owner did not answer ends no program: the poll looks', () => {
    const seen: string[] = [];
    const watcher = watch('/w/deep', { interval: 100 }, (event, name) =>
      seen.push(`${event} ${name}`),
    );
    watchFile('/w/deep/a.txt', { interval: 100 }, (curr) => seen.push(`size ${curr.size}`));
    vi.advanceTimersByTime(200);
    setWriteCount(() => {
      throw new Error('child filesystem transport failed (504)');
    });
    store.writeFileSync('/w/deep/a.txt', new Uint8Array([1, 2]));
    vi.advanceTimersByTime(101);
    expect(seen.sort()).toEqual(['change a.txt', 'size 2']);
    watcher.close();
    unwatchFile('/w/deep/a.txt');
  });

  describe('the owner gives no answer to one read, the file stays', () => {
    const FILE = '/w/deep/a.txt';
    /** The transport's own error for the Service Worker's 504. */
    const noAnswer = (): unknown => {
      class Blocked {
        status = 504;
        open() {}
        send() {}
        getResponseHeader = () => 'v1';
      }
      vi.stubGlobal('XMLHttpRequest', Blocked);
      try {
        return createNoCoiChildSyncApi('https://rifty.test/sync?answers=marked').call(
          'fs.stat',
          {},
        );
      } catch (error) {
        return error;
      } finally {
        vi.unstubAllGlobals();
      }
    };
    /** The nth read of `path` from now gets no answer: a child without isolation, its owner blocked. */
    const silence = (name: 'readdirSync' | 'statSync' | 'lstatSync', path: string, nth = 1) => {
      const read = store[name].bind(store) as (path: string) => never;
      let asked = 0;
      store[name] = (asking: string) => {
        if (asking === path) asked += 1;
        if (asking === path && asked === nth) throw noAnswer();
        return read(asking);
      };
      return () => asked;
    };
    const open: FSWatcher[] = [];
    afterEach(() => {
      for (const watcher of open.splice(0)) watcher.close();
      unwatchFile(FILE);
    });
    const start = () => {
      const seen: string[] = [];
      const on = (who: string) => (event: string, name: string | null) =>
        seen.push(`${who} ${event} ${name}`);
      open.push(
        watch('/w', { recursive: true, interval: 100 }, on('tree')),
        watch('/w/deep', { interval: 100 }, on('dir')),
        watch(FILE, { interval: 100 }, on('file')),
      );
      watchFile(FILE, { interval: 100 }, (curr) => seen.push(`size ${curr.size}`));
      vi.advanceTimersByTime(200);
      return seen;
    };

    it.each([
      ['lstatSync', FILE, 1],
      ['lstatSync', FILE, 2],
      ['lstatSync', '/w/deep', 1],
      ['statSync', FILE, 1],
      ['readdirSync', '/w', 1],
      ['readdirSync', '/w/deep', 1],
      ['readdirSync', '/w/deep', 2],
    ] as const)(
      '%s %s, read %i: nothing is told; the next look tells a removal',
      (name, path, nth) => {
        const seen = start();
        const asked = silence(name, path, nth);
        store.chmodSync('/', 0o700);
        vi.advanceTimersByTime(400);
        expect(asked()).toBeGreaterThan(nth);
        expect(seen).toEqual([]);

        store.rmSync(FILE, {});
        vi.advanceTimersByTime(101);
        expect(seen.sort()).toEqual([
          'dir rename a.txt',
          'file rename a.txt',
          'size 0',
          'tree rename deep/a.txt',
        ]);
      },
    );

    it('a write the unanswered look was for is told by the next one, once', () => {
      const seen = start();
      silence('lstatSync', FILE, 2);
      silence('statSync', FILE);
      store.writeFileSync(FILE, new Uint8Array([1, 2]));
      vi.advanceTimersByTime(400);
      expect(seen.sort()).toEqual([
        'dir change a.txt',
        'file change a.txt',
        'size 2',
        'tree change deep/a.txt',
      ]);
    });

    const gone = ['dir rename a.txt', 'file rename a.txt', 'size 0', 'tree rename deep/a.txt'];

    it('a watcher without an answer holds no other back', () => {
      store.mkdirSync('/other', {});
      open.push(watch('/other', { interval: 100 }, () => {}));
      const seen = start();
      silence('readdirSync', '/other');
      store.rmSync(FILE, {});
      vi.advanceTimersByTime(101);
      expect(seen.sort()).toEqual(gone);
    });

    it('a directory the owner can never list, an answer too, silences nothing', () => {
      store.mkdirSync('/w/huge', {});
      const read = store.readdirSync.bind(store);
      store.readdirSync = (path) => {
        if (path === '/w/huge') throw new Error('the reply is larger than the ring');
        return read(path);
      };
      const seen = start();
      store.rmSync(FILE, {});
      vi.advanceTimersByTime(101);
      expect(seen.sort()).toEqual(gone);
    });

    it('the first read of a watcher: the first answer is what it compares with', () => {
      open.push(watch('/w', { interval: 100 }, () => {}));
      vi.advanceTimersByTime(300);
      const seen: string[] = [];
      silence('readdirSync', '/w/deep');
      open.push(watch('/w/deep', { interval: 100 }, (event) => seen.push(`dir ${event}`)));
      silence('statSync', FILE);
      watchFile(FILE, { interval: 100 }, (curr) => seen.push(`size ${curr.size}`));
      vi.advanceTimersByTime(300);
      expect(seen).toEqual([]);
      store.rmSync(FILE, {});
      vi.advanceTimersByTime(101);
      expect(seen.sort()).toEqual(['dir rename', 'size 0']);
    });

    /** The reads of `path` by `name` from now. */
    const counted = (name: 'statSync' | 'lstatSync', path: string) => {
      const read = store[name].bind(store) as (path: string) => never;
      let asked = 0;
      store[name] = (asking: string) => {
        if (asking === path) asked += 1;
        return read(asking);
      };
      return () => asked;
    };
    const sizes = (seen: string[]) => (curr: Stats, prev: Stats) =>
      seen.push(`${prev.size}->${curr.size}`);

    // Node v24 (parity fs/watchfile-edit-before-first-poll): an edit 40 ms after watchFile → 1->2.
    it('the first read got no answer: an edit before the first poll is told, from what it replaced', () => {
      silence('statSync', FILE);
      const asked = counted('statSync', FILE);
      const seen: string[] = [];
      watchFile(FILE, { interval: 100 }, sizes(seen));
      vi.advanceTimersByTime(40);
      store.writeFileSync(FILE, new Uint8Array([1, 2]));
      vi.advanceTimersByTime(101);
      expect(seen).toEqual(['1->2']);
      store.writeFileSync(FILE, new Uint8Array([1, 2, 3]));
      vi.advanceTimersByTime(101);
      expect(seen).toEqual(['1->2', '2->3']);
      // The repeat at registration, then a poll for each write.
      expect(asked()).toBe(4);
    });

    it('the first read and its repeat got no answer: watchFile throws what statSync throws', () => {
      const error = noAnswer();
      let refused = 0;
      const blocked = (name: 'statSync' | 'lstatSync') => {
        const read = store[name].bind(store) as (path: string) => never;
        store[name] = (asking: string) => {
          if (asking === FILE) {
            refused += 1;
            throw error;
          }
          return read(asking);
        };
        return () => {
          store[name] = read;
        };
      };
      const answers = [blocked('statSync'), blocked('lstatSync')];
      let fromStat: unknown;
      try {
        statSync(FILE);
      } catch (thrown) {
        fromStat = thrown;
      }
      expect(fromStat).toBe(error);
      const seen: string[] = [];
      const timers = vi.getTimerCount();
      refused = 0;
      let thrown: unknown;
      try {
        watchFile(FILE, { interval: 100 }, sizes(seen));
      } catch (caught) {
        thrown = caught;
      }
      expect(thrown).toBe(error);
      // Each is a wait of 30 s: the first and one repeat.
      expect(refused).toBe(2);
      expect(vi.getTimerCount()).toBe(timers);
      for (const answer of answers) answer();
      // Nothing was left watching: the next watchFile starts its own poll, from a read of its own.
      const asked = counted('statSync', FILE);
      watchFile(FILE, { interval: 100 }, sizes(seen));
      expect(asked()).toBe(1);
      vi.advanceTimersByTime(40);
      store.writeFileSync(FILE, new Uint8Array([1, 2]));
      vi.advanceTimersByTime(101);
      expect(seen).toEqual(['1->2']);
    });

    it('a missing file is an answer: one read, one zeroed call, as Node', () => {
      store.rmSync(FILE, {});
      const asked = counted('statSync', FILE);
      const seen: string[] = [];
      watchFile(FILE, { interval: 100 }, sizes(seen));
      expect(asked()).toBe(1);
      vi.advanceTimersByTime(101);
      expect(seen).toEqual(['0->0']);
      store.writeFileSync(FILE, new Uint8Array([1, 2]));
      vi.advanceTimersByTime(101);
      expect(seen).toEqual(['0->0', '0->2']);
    });

    it('the first read answered: watchFile reads once', () => {
      const asked = counted('statSync', FILE);
      watchFile(FILE, { interval: 100 }, () => {});
      expect(asked()).toBe(1);
    });

    /** The next `n` reads, whatever their path, get no answer: the owner blocked for `n` waits. */
    const blockFor = (n: number) => {
      const error = noAnswer();
      let refused = 0;
      for (const name of ['readdirSync', 'statSync', 'lstatSync'] as const) {
        const read = store[name].bind(store) as (path: string) => never;
        store[name] = (asking: string) => {
          if (refused >= n) return read(asking);
          refused += 1;
          throw error;
        };
      }
      return { error, refused: () => refused };
    };
    const WATCHED = [
      ['a tree', '/w', { recursive: true }, 'change deep/a.txt'],
      ['a directory', '/w/deep', {}, 'change a.txt'],
      ['a file', FILE, {}, 'change a.txt'],
    ] as const;

    // Node v24: the watcher tells the edit. A no-COI child whose owner is blocked at the watch for
    // longer than one wait (no-coi-watchfile-first-stat.spec.ts): the repeat is answered.
    it.each(WATCHED)(
      'fs.watch of %s, its first read got no answer: an edit before the first poll is told',
      (_, path, options, told) => {
        const { refused } = blockFor(1);
        const seen: string[] = [];
        open.push(
          watch(path, { ...options, interval: 100 }, (event, name) =>
            seen.push(`${event} ${name}`),
          ),
        );
        expect(refused()).toBe(1);
        store.writeFileSync(FILE, new Uint8Array([1, 2]));
        vi.advanceTimersByTime(101);
        expect(seen).toEqual([told]);
      },
    );

    it.each(WATCHED)(
      'fs.watch of %s, its first read and the repeat got no answer: it throws what statSync throws',
      (_, path, options) => {
        const timers = vi.getTimerCount();
        const { error, refused } = blockFor(2);
        let thrown: unknown;
        try {
          open.push(watch(path, { ...options, interval: 100 }, () => {}));
        } catch (caught) {
          thrown = caught;
        }
        // No answer is no "missing": never a watcher that tells nothing.
        expect(thrown).toBe(error);
        // Each is a wait of 30 s: the first and one repeat.
        expect(refused()).toBe(2);
        expect(vi.getTimerCount()).toBe(timers);
      },
    );

    it('fs.watch of a missing path, its first read got no answer: ENOENT, as Node', () => {
      blockFor(1);
      let thrown: unknown;
      try {
        watch('/w/none', { interval: 100 }, () => {});
      } catch (caught) {
        thrown = caught;
      }
      expect(thrown).toMatchObject({ code: 'ENOENT', syscall: 'watch' });
    });

    // Declared (compat `fs.watch`): Node watches a missing tree silently. Without an answer to the stat
    // and its repeat nobody knows that it is missing, so it throws, as a tree that is there.
    it.each([
      ['answered: a silent watcher, as Node', 1],
      ['the repeat got no answer: the transport error', 2],
    ] as const)('fs.watch of a missing path with `recursive`, %s', (_, unanswered) => {
      const { error } = blockFor(unanswered);
      let thrown: unknown;
      const seen: unknown[] = [];
      try {
        open.push(
          watch('/w/none', { recursive: true, interval: 100 }, (...told) => seen.push(told)),
        );
      } catch (caught) {
        thrown = caught;
      }
      expect(thrown).toBe(unanswered === 2 ? error : undefined);
      store.writeFileSync('/w/none', new Uint8Array(1));
      vi.advanceTimersByTime(400);
      expect(seen).toEqual([]);
    });
  });

  it('a write between the watch and its first poll is reported', () => {
    const early = watch('/w', { interval: 100 }, () => {});
    vi.advanceTimersByTime(200);
    const seen: string[] = [];
    const late = watch('/w/deep', { interval: 100 }, (event, name) =>
      seen.push(`${event} ${name}`),
    );
    store.writeFileSync('/w/deep/b.txt', new Uint8Array([1]));
    vi.advanceTimersByTime(101);
    expect(seen).toEqual(['rename b.txt']);
    early.close();
    late.close();
  });

  it('a file of a removed and rewritten directory keeps its events', () => {
    const seen: string[] = [];
    const watcher = watch('/w', { recursive: true, interval: 100 }, (event, name) =>
      seen.push(`${event} ${name}`),
    );
    vi.advanceTimersByTime(200);
    store.rmSync('/w/deep', { recursive: true });
    vi.advanceTimersByTime(101);
    expect(seen.splice(0).sort()).toEqual(['rename deep', 'rename deep/a.txt']);
    store.mkdirSync('/w/deep', {});
    vi.advanceTimersByTime(101);
    expect(seen).toEqual(['rename deep']);
    watcher.close();
  });
});
