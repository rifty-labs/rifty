/**
 * ADR-0558 §3: every bridge function a guest can call is
 * guest-controlled input. The export's wrapper accepts a value only when the
 * contract allows it, refuses with a guest-safe `TypeError` (no host frame),
 * never lets a hook failure through as a host error, stops all host timers at
 * `close()`, and `exitStatus` reads anything but an integer 0..255 as 1.
 */
import { readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const carrier = it;

interface Functions {
  write(fd: unknown, bytes: unknown): void;
  timerStart(id: unknown, ms: unknown, repeat: unknown): void;
  timerClear(id: unknown): void;
  now(): number;
  random(n: unknown): Uint8Array;
  exhausted(): void;
  call(index: unknown, bytes: unknown): number;
  subtleStart(op: unknown, argsBytes: unknown): number;
  subtleRelease(keyId: unknown): void;
  subtleSupports(argsBytes: unknown): Uint8Array;
  memoryUsage(): Float64Array | undefined;
  asset(name: unknown): Uint8Array;
}
interface Export {
  createHostBridge(hooks: {
    write(fd: 1 | 2, bytes: Uint8Array): void;
    fire(id: number): unknown;
    exhausted?(): void;
    call?(index: number, bytes: Uint8Array): number;
    subtleSettle?(id: number, ok: boolean, bytes: Uint8Array): unknown;
    memoryUsage?(): Record<string, number>;
  }): {
    functions: Functions;
    timeOrigin: number;
    pendingSubtle(): number;
    close(): void;
  };
  exitStatus(value: unknown): number;
}
// Loaded per test: before the export lands this import is the RED.
const load = async (): Promise<Export> => (await import('../src/index.ts')) as unknown as Export;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const GARBAGE: readonly unknown[] = [
  undefined,
  null,
  0,
  -1,
  1.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  2 ** 53,
  2 ** 52,
  2 ** 31,
  2 ** 31 - 1,
  65536,
  65537,
  '1',
  'pwn',
  {},
  { byteLength: 0, x: 1 },
  { byteLength: 5, buffer: 1 },
  [],
  [1, 2],
  () => 1,
  new Proxy({}, {}),
  'x'.repeat(1e5),
  new ArrayBuffer(4),
  new Uint16Array(2),
  new DataView(new ArrayBuffer(2)),
  Symbol('s'),
  10n,
  true,
];

/** The contract: the only values each argument may take. */
const VALID: Readonly<Record<string, (v: unknown) => boolean>> = {
  'write(fd)': (v) => v === 1 || v === 2,
  'write(bytes)': (v) => v instanceof Uint8Array,
  'timerStart(id)': (v) =>
    Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 2 ** 31 - 1,
  'timerStart(ms)': (v) => typeof v === 'number' && v >= 0 && v <= 2 ** 31 - 1,
  'timerStart(repeat)': (v) => typeof v === 'boolean',
  'timerClear(id)': (v) =>
    Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 2 ** 31 - 1,
  'random(n)': (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 65536,
  'call(index)': (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 2 ** 31 - 1,
  'call(bytes)': (v) => v instanceof Uint8Array,
  'subtleStart(op)': () => false,
  'subtleStart(bytes)': () => false,
  'subtleRelease(keyId)': (v) =>
    Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 2 ** 31 - 1,
  'subtleSupports(bytes)': () => false,
  'asset(name)': () => false,
};

/** Live host timers of this process. */
const timeouts = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;

const HOST_PATH = /file:|node:internal|\/node_modules\/|\.ts:|\.js:/;

describe('createHostBridge argument validation (ADR-0558 §3)', () => {
  carrier(
    'accepts a value only when the contract allows it, and refuses guest-safely',
    async () => {
      const { createHostBridge } = await load();
      const written: [number, Uint8Array][] = [];
      let exhausted = 0;
      const { functions, close } = createHostBridge({
        write: (fd, bytes) => written.push([fd, bytes]),
        fire: () => {},
        exhausted: () => void exhausted++,
        call: () => 1,
        subtleSettle: () => {},
      });
      // Nothing guest-callable beyond the contract.
      expect(Object.keys(functions).sort()).toEqual([
        'asset',
        'call',
        'exhausted',
        'memoryUsage',
        'now',
        'random',
        'subtleRelease',
        'subtleStart',
        'subtleSupports',
        'timerClear',
        'timerStart',
        'write',
      ]);
      const emptyArgs = Uint8Array.of(14, 0, 0, 0, 0);
      const calls: [string, (g: unknown) => unknown][] = [
        ['write(fd)', (g) => functions.write(g, Uint8Array.of(120))],
        ['write(bytes)', (g) => functions.write(1, g)],
        ['timerStart(id)', (g) => functions.timerStart(g, 0, false)],
        ['timerStart(ms)', (g) => functions.timerStart(7, g, false)],
        ['timerStart(repeat)', (g) => functions.timerStart(8, 0, g)],
        ['timerClear(id)', (g) => functions.timerClear(g)],
        ['random(n)', (g) => functions.random(g)],
        ['call(index)', (g) => functions.call(g, Uint8Array.of(0))],
        ['call(bytes)', (g) => functions.call(0, g)],
        ['subtleStart(op)', (g) => functions.subtleStart(g, emptyArgs)],
        ['subtleStart(bytes)', (g) => functions.subtleStart('digest', g)],
        ['subtleRelease(keyId)', (g) => functions.subtleRelease(g)],
        ['subtleSupports(bytes)', (g) => functions.subtleSupports(g)],
        ['asset(name)', (g) => functions.asset(g)],
      ];
      const bad: string[] = [];
      for (const g of GARBAGE) {
        for (const [label, call] of calls) {
          let refused: unknown;
          const armed = timeouts();
          try {
            call(g);
          } catch (error) {
            refused = error;
          }
          const allowed = (VALID[label] as (v: unknown) => boolean)(g);
          // A refused call has no effect: no host timer armed (or cleared).
          if (refused !== undefined && timeouts() !== armed)
            bad.push(`${label} armed on ${String(g).slice(0, 20)}`);
          if (refused === undefined) {
            if (!allowed) bad.push(`${label} accepted ${String(g).slice(0, 20)}`);
            continue;
          }
          if (allowed) bad.push(`${label} refused a valid ${String(g).slice(0, 20)}`);
          const error = refused as Error;
          if (!(error instanceof TypeError) || !error.message.startsWith('isolate-host bridge: ')) {
            bad.push(`${label} threw ${String(error).slice(0, 60)}`);
          }
          if (HOST_PATH.test(String(error.stack))) bad.push(`${label} leaked a host path`);
        }
      }
      expect(bad).toEqual([]);
      // The bridge's own refusal reaches the guest with its own text.
      expect(() => functions.write(3, Uint8Array.of(1))).toThrow(
        /^isolate-host bridge: write: fd must be 1 or 2$/,
      );
      expect(() => functions.random(65537)).toThrow(
        /^isolate-host bridge: random: length must be an integer in 0\.\.65536$/,
      );
      // Only valid calls reached the hook, and valid calls still work after the abuse.
      expect(written.every(([fd, b]) => (fd === 1 || fd === 2) && b instanceof Uint8Array)).toBe(
        true,
      );
      written.length = 0;
      expect(functions.random(4)).toHaveLength(4);
      functions.write(2, Uint8Array.of(65));
      expect(written).toEqual([[2, Uint8Array.of(65)]]);
      functions.exhausted();
      expect(exhausted).toBe(1);
      close();
    },
  );

  carrier(
    'a throwing embedder hook reaches the guest as a guest-safe refusal, never a host error',
    async () => {
      const { createHostBridge } = await load();
      const { functions, close } = createHostBridge({
        write: () => {
          throw new Error(`host secret at ${import.meta.url}`);
        },
        fire: () => {},
      });
      let caught: unknown;
      try {
        functions.write(1, Uint8Array.of(1));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TypeError);
      expect(String((caught as Error).message)).toBe('isolate-host bridge: write failed');
      expect(String((caught as Error).stack)).not.toMatch(HOST_PATH);
      close();
    },
  );

  carrier('the guest clock starts with the bridge, never at the host process start', async () => {
    const { createHostBridge } = await load();
    await sleep(30);
    const { functions, timeOrigin, close } = createHostBridge({ write: () => {}, fire: () => {} });
    const first = functions.now();
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(20);
    const until = Date.now() + 50;
    let spun = first;
    while (spun - first < 2 && Date.now() < until) spun = functions.now();
    expect(spun).toBeGreaterThan(first + 1);
    // timeOrigin + now() is the wall clock, so a constant `now()` or a host-uptime origin fails.
    expect(Math.abs(timeOrigin + functions.now() - Date.now())).toBeLessThan(50);
    expect(timeOrigin - performance.timeOrigin).toBeGreaterThan(25);
    close();
  });

  carrier('random() is random, not a fixed fill', async () => {
    const { createHostBridge } = await load();
    const { functions, close } = createHostBridge({ write: () => {}, fire: () => {} });
    const a = functions.random(32);
    const b = functions.random(32);
    expect(a).toHaveLength(32);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(new Set([...a, ...b]).size).toBeGreaterThan(16);
    close();
  });

  carrier("a hook's own bridge-looking TypeError is still a guest-safe refusal", async () => {
    const { createHostBridge } = await load();
    const { functions, close } = createHostBridge({
      write: () => {
        throw new TypeError(`isolate-host bridge: host detail ${import.meta.url}`);
      },
      fire: () => {},
    });
    let caught: unknown;
    try {
      functions.write(1, Uint8Array.of(1));
    } catch (error) {
      caught = error;
    }
    expect(String((caught as Error).message)).toBe('isolate-host bridge: write failed');
    expect(String((caught as Error).stack)).not.toMatch(HOST_PATH);
    close();
  });

  carrier('a fired one-shot timer leaves nothing behind in the bridge', async () => {
    const { createHostBridge } = await load();
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    let fired = 0;
    const { functions, close } = createHostBridge({ write: () => {}, fire: () => void fired++ });
    const N = 50_000;
    gc();
    const base = process.memoryUsage().heapUsed;
    for (let id = 1; id <= N; id++) functions.timerStart(id, 0, false);
    const until = Date.now() + 20_000;
    while (fired < N && Date.now() < until) await sleep(20);
    expect(fired).toBe(N);
    gc();
    const kept = process.memoryUsage().heapUsed - base;
    close();
    // Kept entries for 5e4 fired timers hold well over 4 MiB.
    expect(kept).toBeLessThan(4 * 1024 * 1024);
  });

  carrier('timers fire by id; close() stops every timer and arms no new one', async () => {
    const { createHostBridge } = await load();
    const fired: number[] = [];
    const { functions, close } = createHostBridge({
      write: () => {},
      fire: (id) => void fired.push(id),
    });
    functions.timerStart(1, 1, false);
    functions.timerStart(2, 1, true);
    functions.timerStart(3, 1, false);
    functions.timerClear(3);
    // Waits for the event, not a time slice: a loaded machine runs fewer 1 ms ticks per 30 ms.
    for (const until = Date.now() + 2000; fired.filter((id) => id === 2).length < 2; ) {
      if (Date.now() > until) break;
      await sleep(5);
    }
    expect(fired.filter((id) => id === 1)).toEqual([1]);
    expect(fired.filter((id) => id === 2).length).toBeGreaterThan(1);
    expect(fired).not.toContain(3);
    functions.timerStart(4, 20, false);
    const before = timeouts();
    close();
    // Every host timer of the bridge is gone, and after close timerStart is a no-op.
    expect(timeouts()).toBe(before - 2);
    const seen = fired.length;
    functions.timerStart(5, 1, false);
    functions.timerStart(6, 1, true);
    expect(timeouts()).toBe(before - 2);
    await sleep(40);
    expect(fired.length).toBe(seen);
  });

  carrier('re-arming an id replaces its timer, and close() still clears it', async () => {
    const { createHostBridge } = await load();
    const { functions, close } = createHostBridge({ write: () => {}, fire: () => {} });
    const before = timeouts();
    functions.timerStart(9, 1000, true);
    functions.timerStart(9, 1000, true);
    functions.timerStart(9, 1000, false);
    expect(timeouts()).toBe(before + 1);
    close();
    expect(timeouts()).toBe(before);
  });

  carrier('a throwing fire hook stays inside the bridge and ends that timer', async () => {
    const { createHostBridge } = await load();
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.prependListener('uncaughtException', onUncaught);
    let calls = 0;
    const { functions, close } = createHostBridge({
      write: () => {},
      fire: () => {
        calls++;
        throw new Error('cannot deliver');
      },
    });
    try {
      functions.timerStart(1, 1, true);
      await sleep(30);
      expect(uncaught).toEqual([]);
      expect(calls).toBe(1);
    } finally {
      process.removeListener('uncaughtException', onUncaught);
      close();
    }
  });
});

describe('exitStatus (ADR-0558 §3)', () => {
  carrier('passes an integer 0..255 through and reads anything else as 1', async () => {
    const { exitStatus } = await load();
    for (const v of [0, 1, 7, 255]) expect(exitStatus(v)).toBe(v);
    const wrong = [
      ...GARBAGE,
      256,
      -0.5,
      0.5,
      254.5,
      { valueOf: () => 0 },
      Promise.resolve(0),
    ].filter((v) => !(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255));
    for (const v of wrong) expect(exitStatus(v), String(typeof v)).toBe(1);
  });
});

describe('interval backpressure (Node: an interval re-arms after its callback ran)', () => {
  carrier('a repeating timer fires again only after its delivery settled', async () => {
    const { createHostBridge } = await load();
    const pending: (() => void)[] = [];
    let fired = 0;
    const { functions, close } = createHostBridge({
      write: () => {},
      fire: () => {
        fired++;
        return new Promise<void>((resolve) => pending.push(resolve));
      },
    });
    functions.timerStart(1, 1, true);
    await sleep(100);
    // ~100 ticks elapsed; the guest is still "running" the first callback.
    expect(fired).toBe(1);
    pending.shift()?.();
    await sleep(50);
    expect(fired).toBe(2);
    close();
  });

  carrier('a rejected delivery ends its timer; a clear while in flight is not undone', async () => {
    const { createHostBridge } = await load();
    let fired = 0;
    const settle: ((ok: boolean) => void)[] = [];
    const { functions, close } = createHostBridge({
      write: () => {},
      fire: () => {
        fired++;
        return new Promise<void>((resolve, reject) =>
          settle.push((ok) => (ok ? resolve() : reject(new Error('disposed')))),
        );
      },
    });
    functions.timerStart(1, 1, true);
    functions.timerStart(2, 1, true);
    await sleep(30);
    expect(fired).toBe(2);
    settle[0]?.(false);
    functions.timerClear(2);
    settle[1]?.(true);
    await sleep(50);
    expect(fired).toBe(2);
    close();
  });

  carrier('close() ends an interval whose delivery is still in flight', async () => {
    const { createHostBridge } = await load();
    let fired = 0;
    let settle = (): void => {};
    const { functions, close } = createHostBridge({
      write: () => {},
      fire: () => {
        fired++;
        return new Promise<void>((resolve) => {
          settle = resolve;
        });
      },
    });
    functions.timerStart(1, 1, true);
    await sleep(30);
    close();
    settle();
    await sleep(50);
    expect(fired).toBe(1);
  });

  carrier(
    'an interval keeps its period from the tick start (Node), not from the callback end',
    async () => {
      // The host clock is the bridge's outer boundary: faked, so the period is exact
      // under any load (on a real clock it is not observable past the delivery latency).
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      try {
        const { createHostBridge } = await load();
        const starts: number[] = [];
        const { functions, close } = createHostBridge({
          write: () => {},
          // The guest "runs" each callback for 150 ms of a 200 ms period.
          fire: () => {
            starts.push(performance.now());
            return new Promise<void>((resolve) => setTimeout(resolve, 150));
          },
        });
        const t0 = performance.now();
        functions.timerStart(1, 200, true);
        await vi.advanceTimersByTimeAsync(1000);
        close();
        // From the start: a tick every 200 ms; from the end it would be every 350.
        expect(starts.map((t) => t - t0)).toEqual([200, 400, 600, 800, 1000]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  carrier('a hook returning no promise keeps the interval running', async () => {
    const { createHostBridge } = await load();
    let fired = 0;
    const { functions, close } = createHostBridge({ write: () => {}, fire: () => void fired++ });
    functions.timerStart(1, 1, true);
    await sleep(100);
    close();
    expect(fired).toBeGreaterThan(5);
  });
});

describe('per-guest host resources (ADR-0563 §7)', () => {
  carrier('a stale delivery of a reused id neither re-arms nor ends the new timer', async () => {
    const { createHostBridge } = await load();
    const settles: (() => void)[] = [];
    let fired = 0;
    const { functions, close } = createHostBridge({
      write: () => {},
      fire: () => {
        fired++;
        return new Promise<void>((resolve) => settles.push(resolve));
      },
    });
    const waitFired = async (n: number, ms: number): Promise<void> => {
      for (const until = Date.now() + ms; fired < n && Date.now() < until; ) await sleep(5);
    };
    functions.timerStart(1, 1, true);
    await waitFired(1, 2000);
    // The guest clears id 1 and arms a new id-1 interval while the old delivery is in flight;
    // the new one ticks too, and its delivery is in flight as well.
    functions.timerClear(1);
    functions.timerStart(1, 200, true);
    await waitFired(2, 2000);
    expect(fired).toBe(2);
    // The old delivery settles. Re-arming the new timer from it would tick within ~1 ms,
    // behind the new delivery still in flight.
    settles[0]?.();
    await sleep(50);
    expect(fired).toBe(2);
    // The new delivery settles: the new timer is alive and ticks again on its own period.
    settles[1]?.();
    await waitFired(3, 2000);
    expect(fired).toBe(3);
    close();
  });

  it('memoryUsage is the hook’s reading in Node’s field order; none without the hook; a throw is guest-safe', async () => {
    const { createHostBridge } = await load();
    const read = (memoryUsage?: () => Record<string, number>) =>
      createHostBridge({
        write: () => {},
        fire: () => {},
        ...(memoryUsage && { memoryUsage }),
      }).functions.memoryUsage();
    const usage = { arrayBuffers: 5, external: 4, heapUsed: 3, heapTotal: 2, rss: 1 };
    expect(read(() => usage)).toEqual(Float64Array.of(1, 2, 3, 4, 5));
    expect(read()).toBeUndefined();
    expect(() =>
      read(() => {
        throw new Error('/host/path');
      }),
    ).toThrow(/^isolate-host bridge: memoryUsage failed$/);
  });

  it('asset serves the files of its list and no path', async () => {
    const { createHostBridge } = await load();
    const { asset } = createHostBridge({ write: () => {}, fire: () => {} }).functions;
    for (const name of [
      '',
      '.',
      'bridge.ts',
      'index.js',
      'guest.js',
      './brotli.wasm',
      '../brotli.wasm',
      '../src/bridge.ts',
      'brotli.wasm/',
      'brotli.wasm\0',
      'BROTLI.WASM',
      '/etc/passwd',
      'file:///etc/passwd',
      '__proto__',
      ['brotli.wasm'],
      { toString: () => 'brotli.wasm' },
    ])
      expect(() => asset(name), String(name)).toThrow(/^isolate-host bridge: asset: no such file$/);
    // Known, but this module runs from `src`, where no build put it: named, without the host's path.
    expect(() => asset('brotli.wasm')).toThrow(
      /^isolate-host bridge: asset: brotli\.wasm is not beside the bridge's module$/,
    );
  });

  it('asset gives each call its own copy of the built file', async () => {
    const built = new URL('../dist/index.js', import.meta.url).href;
    const { createHostBridge } = (await import(built)) as Export;
    const { asset } = createHostBridge({ write: () => {}, fire: () => {} }).functions;
    const file = readFileSync(
      new URL('../../runtime-js/src/zlib-engine/generated/brotli.wasm', import.meta.url),
    );
    const first = asset('brotli.wasm');
    expect(file.equals(first)).toBe(true);
    first.fill(0);
    expect(file.equals(asset('brotli.wasm'))).toBe(true);
  });

  carrier(
    'subtleStart enforces 1 active op, node-count cap, retained key bytes, supports key handles, and drops late settles after close()',
    async () => {
      const { createHostBridge } = await load();
      const { decodeSubtleValue, encodeSubtleArgs, decodeSupportsResult } = await import(
        '../src/subtle-codec.ts'
      );
      const settled: { id: number; ok: boolean; bytes: Uint8Array }[] = [];
      let wake: (() => void) | undefined;
      const nextSettle = (): Promise<{ id: number; ok: boolean; bytes: Uint8Array }> =>
        settled.length > 0
          ? Promise.resolve(settled.shift()!)
          : new Promise((resolve) => {
              wake = () => {
                wake = undefined;
                resolve(settled.shift()!);
              };
            });
      const { functions, close, pendingSubtle } = createHostBridge({
        write: () => {},
        fire: () => {},
        subtleSettle: (id, ok, bytes) => {
          settled.push({ id, ok, bytes });
          wake?.();
        },
      });
      // Truncated / malformed wire bytes are refused guest-safely.
      expect(() => functions.subtleStart('digest', Uint8Array.of(255))).toThrow(
        /^isolate-host bridge: subtleStart: /,
      );
      // Forged key handle ref (array of 1 element: TAG_KEY_REF=12, id=99) is refused on both start & supports.
      const forgedKeyRef = Uint8Array.of(14, 1, 0, 0, 0, 12, 99, 0, 0, 0);
      expect(() => functions.subtleStart('exportKey', forgedKeyRef)).toThrow(
        /^isolate-host bridge: subtleStart: unknown key handle 99$/,
      );
      expect(() => functions.subtleSupports(forgedKeyRef)).toThrow(
        /^isolate-host bridge: subtleSupports: unknown key handle 99$/,
      );
      // Oversized node count (2 MiB of 1-byte TAG_UNDEFINED entries) is refused at MAX_SUBTLE_NODES + 1.
      const tooManyNodes = new Uint8Array(5 + 2 * 1024 * 1024);
      tooManyNodes[0] = 14; // TAG_ARRAY
      new DataView(tooManyNodes.buffer).setUint32(1, 2 * 1024 * 1024, true);
      expect(() => functions.subtleStart('digest', tooManyNodes)).toThrow(
        /^isolate-host bridge: subtleStart: node count over bound$/,
      );

      // Oversized TAG_BIGINT string (> 128 chars) is refused on host decode without parsing huge BigInt.
      const bigIntWire = new Uint8Array(5 + 1 + 5 + 200);
      bigIntWire[0] = 14; // TAG_ARRAY
      new DataView(bigIntWire.buffer).setUint32(1, 1, true);
      bigIntWire[5] = 16; // TAG_BIGINT
      bigIntWire[6] = 5; // TAG_LATIN1
      new DataView(bigIntWire.buffer).setUint32(7, 200, true);
      bigIntWire.fill(57, 11); // '9'
      expect(() => functions.subtleStart('digest', bigIntWire)).toThrow(
        /^isolate-host bridge: subtleStart: bigint too large$/,
      );

      // 1-node 4 MiB Latin-1 string decodes cleanly via chunked subarray (no per-char defineData stall).
      const bigStrArgs = encodeSubtleArgs(
        ['a'.repeat(4 * 1024 * 1024)],
        undefined,
        8 * 1024 * 1024,
      );
      const bigStrId = functions.subtleStart('digest', bigStrArgs);
      expect(bigStrId).toBeGreaterThan(0);
      const bigStrRes = await nextSettle();
      expect(bigStrRes.id).toBe(bigStrId);
      expect(bigStrRes.ok).toBe(false);

      // Direct codec depth boundary: depths 31 and 32 encode & decode cleanly; depth 33 refuses.
      const { decodeSubtleArgs, SubtleCodecLimit } = await import('../src/subtle-codec.ts');
      const mkDepth = (d: number): unknown => {
        let cur: unknown = 1;
        for (let i = 0; i < d; i++) cur = { a: cur };
        return cur;
      };
      expect(
        decodeSubtleArgs(encodeSubtleArgs([mkDepth(31)], undefined, 4096), undefined, 4096),
      ).toHaveLength(1);
      expect(
        decodeSubtleArgs(encodeSubtleArgs([mkDepth(32)], undefined, 4096), undefined, 4096),
      ).toHaveLength(1);
      expect(() => encodeSubtleArgs([mkDepth(33)], undefined, 4096)).toThrow(SubtleCodecLimit);

      // 1 active op per call: a 2nd concurrent subtleStart while op 1 is still active is refused.
      const validDigest = encodeSubtleArgs(['SHA-256', new Uint8Array([1])], undefined, 1024);
      const id1 = functions.subtleStart('digest', validDigest);
      expect(id1).toBeGreaterThan(0);
      expect(pendingSubtle()).toBe(1);
      expect(() => functions.subtleStart('digest', validDigest)).toThrow(
        /^isolate-host bridge: subtleStart: in-flight limit exceeded$/,
      );
      const res1 = await nextSettle();
      expect(res1.id).toBe(id1);
      expect(res1.ok).toBe(true);
      expect(pendingSubtle()).toBe(0);

      // Retained key bytes cap + release reclaims bytes; supports resolves live key handles.
      const bigRaw = new Uint8Array(17 * 1024 * 1024);
      const importBig = encodeSubtleArgs(
        ['raw', bigRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']],
        undefined,
        32 * 1024 * 1024 + 65536,
      );
      functions.subtleStart('importKey', importBig);
      const k1Res = await nextSettle();
      expect(k1Res.ok).toBe(true);
      let key1Id = 0;
      decodeSubtleValue(k1Res.bytes, (meta) => {
        key1Id = meta.id;
        return meta;
      });
      expect(key1Id).toBeGreaterThan(0);
      // Second 17 MiB key exceeds 32 MiB retained cap before storing.
      functions.subtleStart('importKey', importBig);
      const k2Fail = await nextSettle();
      expect(k2Fail.ok).toBe(false);
      // Releasing key1 reclaims the 17 MiB budget so a new 17 MiB import succeeds.
      functions.subtleRelease(key1Id);
      functions.subtleStart('importKey', importBig);
      const k2Ok = await nextSettle();
      expect(k2Ok.ok).toBe(true);
      let key2Id = 0;
      decodeSubtleValue(k2Ok.bytes, (meta) => {
        key2Id = meta.id;
        return meta;
      });
      functions.subtleRelease(key2Id);

      // Generate ECDH keypair and pass its public key handle into synchronous subtleSupports.
      const genArgs = encodeSubtleArgs(
        [{ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']],
        undefined,
        4096,
      );
      functions.subtleStart('generateKey', genArgs);
      const genRes = await nextSettle();
      expect(genRes.ok).toBe(true);
      const pair = decodeSubtleValue(genRes.bytes, (meta) => meta) as {
        publicKey: { id: number };
      };
      const supArgs = encodeSubtleArgs(
        ['deriveBits', { name: 'ECDH', public: pair.publicKey }],
        (o) => (o === pair.publicKey ? pair.publicKey.id : undefined),
        4096,
      );
      const supRes = decodeSupportsResult(functions.subtleSupports(supArgs));
      expect(supRes).toEqual({ ok: true, value: true });

      // Starting an op and closing immediately drops the late completion.
      const validEmptyArgs = Uint8Array.of(14, 0, 0, 0, 0);
      const lateId = functions.subtleStart('digest', validEmptyArgs);
      expect(lateId).toBeGreaterThan(0);
      close();
      expect(functions.subtleStart('digest', validEmptyArgs)).toBe(0);
      while (pendingSubtle() > 0) await new Promise<void>((r) => setImmediate(r));
      expect(settled).toEqual([]);
    },
  );
});
