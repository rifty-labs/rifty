/**
 * Event-driven `awaitDrain` parking & parity in real V8 isolates:
 * 1. Observable proof that an isolate waiting on a 300ms `setTimeout` (both `run` and `runFile`)
 *    does NOT spin a 1ms polling loop, and fast sync runs pay zero 1ms timer hops.
 * 2. Exact Node parity on `beforeExit` re-arming & throwing, `unref()`, `process.exit()`,
 *    unhandled rejections, `Atomics.waitAsync`, `WebAssembly.compile`/`instantiate`,
 *    `crypto.subtle`, `drainFromLaunch` (`runFile`), and concurrent runs.
 * 3. Faults: cancelled timers, rapid `ref`/`unref` oscillation, and nested async holds.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NATURAL_EXIT, createHostBridge, snapshotFs } from '@riftydev/isolate-guest';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import ivm from 'isolated-vm';
import { describe, expect, it } from 'vitest';
import { createSandbox, runCode } from '../src/index.ts';
import { nodeEval, nodeRun } from './support.ts';

const guestSource = readFileSync(new URL('../dist/guest.js', import.meta.url), 'utf8');
// Minimal valid Wasm module (magic + version).
const MIN_WASM = 'new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])';

interface BridgeTimerStats {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timerStarts: number;
  readonly oneMsStarts: number;
  readonly zeroStarts: number;
  readonly delays: readonly number[];
  readonly wallMs: number;
}

/** Run guest code directly against `dist/guest.js` and observe exact `bridge.timerStart` counts. */
async function measureGuestTimers(
  mode:
    | { readonly kind: 'eval'; readonly code: string }
    | { readonly kind: 'file'; readonly path: string; readonly content: string },
  opts?: {
    readonly sharedBuffer?: SharedArrayBuffer;
    readonly onStarted?: () => void;
  },
): Promise<BridgeTimerStats> {
  let timerStarts = 0;
  let oneMsStarts = 0;
  let zeroStarts = 0;
  const delays: number[] = [];
  const chunks: { 1: Uint8Array[]; 2: Uint8Array[] } = { 1: [], 2: [] };

  const isolate = new ivm.Isolate({ memoryLimit: 128 });
  const context = await isolate.createContext();
  const jail = context.global;
  const guestFire: { ref?: ivm.Reference<(id: number) => void> } = {};
  const bridge = createHostBridge({
    write: (fd, bytes) => {
      chunks[fd].push(new Uint8Array(bytes));
    },
    fire: (id) => guestFire.ref?.apply(undefined, [id]),
    exhausted: () => {},
  });
  const originalTimerStart = bridge.functions.timerStart;
  bridge.functions.timerStart = (id, ms, repeat) => {
    timerStarts += 1;
    delays.push(ms);
    if (ms === 0) zeroStarts += 1;
    if (ms === 1) oneMsStarts += 1;
    return originalTimerStart(id, ms, repeat);
  };

  try {
    const names = Object.keys(bridge.functions);
    for (const [name, fn] of Object.entries(bridge.functions)) {
      await jail.set(`__riftyHost_${name}`, new ivm.Callback(fn));
    }
    if (opts?.sharedBuffer !== undefined) {
      await jail.set('__testSab', new ivm.ExternalCopy(opts.sharedBuffer).copyInto());
    }
    await context.eval(`{
      const bridge = { timeOrigin: ${bridge.timeOrigin}, allowSharedArrayBuffer: true, functions: Object.freeze([]) };
      for (const name of ${JSON.stringify(names)}) {
        bridge[name] = globalThis['__riftyHost_' + name];
        delete globalThis['__riftyHost_' + name];
      }
      Object.defineProperty(globalThis, '__riftyIsolateHost', { value: Object.freeze(bridge), configurable: true });
    }`);
    const script = await isolate.compileScript(guestSource);
    await script.run(context);
    const guest = await jail.get('__riftyGuest', { reference: true });
    guestFire.ref = await guest.get('fire', { reference: true });
    const status = await guest.get('status', { reference: true });

    let code: unknown;
    const t0 = performance.now();
    opts?.onStarted?.();
    if (mode.kind === 'eval') {
      const start = await guest.get('run', { reference: true });
      code = await start.apply(undefined, [mode.code], {
        arguments: { copy: true },
        result: { promise: true, copy: true },
      });
    } else {
      const fs = new MemoryFsSync();
      fs.mkdirSync('/workspace', { recursive: true });
      fs.writeFileSync(`/workspace/${mode.path}`, new TextEncoder().encode(mode.content));
      const snap = snapshotFs(fs, { template: null, maxBytes: 1024 * 1024 });
      const restore = await guest.get('restore', { reference: true });
      await restore.apply(undefined, [snap, { template: null, maxBytes: 1024 * 1024 }], {
        arguments: { copy: true },
      });
      const start = await guest.get('runFile', { reference: true });
      code = await start.apply(undefined, [mode.path, []], {
        arguments: { copy: true },
        result: { promise: true, copy: true },
      });
    }
    while (code === NATURAL_EXIT) {
      code = await status.apply(undefined, [], { result: { copy: true } });
    }
    const wallMs = performance.now() - t0;
    const decoder = new TextDecoder();
    const decode = (list: Uint8Array[]): string =>
      list.map((b) => decoder.decode(b, { stream: true })).join('') + decoder.decode();
    return {
      exitCode: typeof code === 'number' ? code : 1,
      stdout: decode(chunks[1]),
      stderr: decode(chunks[2]),
      timerStarts,
      oneMsStarts,
      zeroStarts,
      delays,
      wallMs,
    };
  } finally {
    bridge.close();
    isolate.dispose();
  }
}

describe('event-driven awaitDrain parking (observable timer proof)', () => {
  it('an isolate waiting on a 300ms setTimeout parks with zero 1ms polling ticks', async () => {
    const stats = await measureGuestTimers({
      kind: 'eval',
      code: "setTimeout(() => console.log('woke'), 300)",
    });
    expect(stats.exitCode).toBe(0);
    expect(stats.stdout).toBe('woke\n');
    expect(stats.stderr).toBe('');
    // Previously ~270–300 bridge.timerStart(id, 1, false) calls; now 1 user timer + <=3 timers-phase drain ticks.
    expect(stats.zeroStarts).toBe(0);
    expect(stats.oneMsStarts).toBeLessThanOrEqual(3);
    expect(stats.timerStarts).toBeLessThanOrEqual(6);
  }, 15_000);

  it('runFile (drainFromLaunch) waiting on a 300ms ESM top-level await parks with zero 1ms polling ticks', async () => {
    const stats = await measureGuestTimers({
      kind: 'file',
      path: 'wait.mjs',
      content: "await new Promise((r) => setTimeout(r, 300)); console.log('esm-woke');",
    });
    expect(stats.exitCode).toBe(0);
    expect(stats.stdout).toBe('esm-woke\n');
    expect(stats.stderr).toBe('');
    // `awaitDrain` runs only initial + post-unref timers-phase ticks, never polling during the 300ms wait.
    expect(stats.oneMsStarts).toBeLessThanOrEqual(4);
    expect(stats.timerStarts).toBeLessThanOrEqual(10);
  }, 15_000);

  it('a fast sync run settles with only its two timers-phase idle-confirm ticks (no check-phase bypass)', async () => {
    const stats = await measureGuestTimers({
      kind: 'eval',
      code: "console.log('sync')",
    });
    expect(stats.exitCode).toBe(0);
    expect(stats.stdout).toBe('sync\n');
    expect(stats.zeroStarts).toBe(0);
    expect(stats.oneMsStarts).toBe(2);
    expect(stats.timerStarts).toBe(2);
  }, 15_000);

  it('external Atomics.notify wakes a parked isolate via adaptive pump, then cancels the pump', async () => {
    const sab = new SharedArrayBuffer(4);
    const hostView = new Int32Array(sab);
    const stats = await measureGuestTimers(
      {
        kind: 'eval',
        code: `
          const view = new Int32Array(globalThis.__testSab);
          const keep = setTimeout(() => console.log('keep-fired'), 5000);
          const res = Atomics.waitAsync(view, 0, 0);
          res.value.then((status) => {
            console.log('woke', status);
            clearTimeout(keep);
            // After waitAsync settles, a subsequent 300ms timer must park with zero pump ticks.
            setTimeout(() => console.log('after-park'), 300);
          });
        `,
      },
      {
        sharedBuffer: sab,
        onStarted: () => {
          setTimeout(() => {
            Atomics.store(hostView, 0, 1);
            Atomics.notify(hostView, 0, 1);
          }, 50);
        },
      },
    );
    expect(stats.exitCode).toBe(0);
    expect(stats.stdout).toBe('woke ok\nafter-park\n');
    // Find the 300ms follow-up timer and prove zero pump timers (2..16ms) or polling ticks ran after it.
    const followUpIdx = stats.delays.indexOf(300);
    expect(followUpIdx).toBeGreaterThanOrEqual(0);
    const afterFollowUp = stats.delays.slice(followUpIdx + 1);
    expect(afterFollowUp.filter((d) => d > 1 && d <= 16)).toEqual([]);
    expect(afterFollowUp.length).toBeLessThanOrEqual(3);
  }, 4_000);
});

describe('event-driven drain Node parity in real isolates', () => {
  it('beforeExit re-arms when a listener schedules async work', async () => {
    const code = `
      let count = 0;
      process.on('beforeExit', (code) => {
        console.log('beforeExit', count, code);
        if (count++ === 0) setTimeout(() => console.log('rearmed'), 25);
      });
      console.log('sync');
    `;
    const [oracle, actual] = await Promise.all([nodeEval(code), runCode(code)]);
    expect(actual).toEqual({ stdout: oracle.stdout, stderr: oracle.stderr, exitCode: oracle.code });
    expect(actual.stdout).toBe('sync\nbeforeExit 0 0\nrearmed\nbeforeExit 1 0\n');
  }, 15_000);

  it('throwing inside beforeExit matches Node (both unhandled and handled)', async () => {
    const handledCode = `
      let threw = false;
      process.on('uncaughtException', (err) => {
        console.log('caught', err.message);
      });
      process.on('beforeExit', (code) => {
        console.log('beforeExit', threw, code);
        if (!threw) {
          threw = true;
          throw new Error('be-boom');
        }
      });
    `;
    const [handledOracle, handledActual] = await Promise.all([
      nodeEval(handledCode),
      runCode(handledCode),
    ]);
    expect(handledActual).toEqual({
      stdout: handledOracle.stdout,
      stderr: handledOracle.stderr,
      exitCode: handledOracle.code,
    });

    const unhandledCode = `
      process.on('beforeExit', () => {
        throw new Error('be-fatal');
      });
    `;
    const [unhandledOracle, unhandledActual] = await Promise.all([
      nodeEval(unhandledCode),
      runCode(unhandledCode),
    ]);
    expect(unhandledActual.exitCode).toBe(unhandledOracle.code);
    expect(unhandledActual.exitCode).toBe(1);
    expect(unhandledActual.stderr).toContain('Error: be-fatal');
  }, 15_000);

  it('unref() timers do not hold a parked drain; ref() re-holds it', async () => {
    const unrefCode = `
      const t = setTimeout(() => console.log('should-not-run'), 5000);
      t.unref();
      console.log('exiting');
    `;
    const [oracle, actual] = await Promise.all([
      nodeEval(unrefCode),
      runCode(unrefCode, { timeoutMs: 3000 }),
    ]);
    expect(actual).toEqual({ stdout: oracle.stdout, stderr: oracle.stderr, exitCode: oracle.code });

    const refBackCode = `
      const t = setTimeout(() => console.log('refed-back'), 30);
      t.unref();
      t.ref();
    `;
    const [oracle2, actual2] = await Promise.all([nodeEval(refBackCode), runCode(refBackCode)]);
    expect(actual2).toEqual({
      stdout: oracle2.stdout,
      stderr: oracle2.stderr,
      exitCode: oracle2.code,
    });
  }, 15_000);

  it('process.exit() and unhandled rejections wake a parked drain immediately', async () => {
    const exitCode = `
      setTimeout(() => console.log('never'), 10000);
      setTimeout(() => { console.log('exiting'); process.exit(42); }, 25);
    `;
    const [exitOracle, exitActual] = await Promise.all([
      nodeEval(exitCode),
      runCode(exitCode, { timeoutMs: 3000 }),
    ]);
    expect(exitActual).toEqual({
      stdout: exitOracle.stdout,
      stderr: exitOracle.stderr,
      exitCode: exitOracle.code,
    });

    const rejCode = `
      setTimeout(() => console.log('never'), 10000);
      setTimeout(() => { Promise.reject(new Error('parked-rej')); }, 25);
    `;
    const [rejOracle, rejActual] = await Promise.all([
      nodeEval(rejCode),
      runCode(rejCode, { timeoutMs: 3000 }),
    ]);
    expect(rejActual.exitCode).toBe(rejOracle.code);
    expect(rejActual.exitCode).toBe(1);
    expect(rejActual.stderr).toContain('Error: parked-rej');
  }, 15_000);

  it('Atomics.waitAsync wakes on notify while parked, and never holds the loop alone', async () => {
    // 1. Notify wakeup from a timer while another long timer parks the loop.
    const notifyCode = `
      const view = new Int32Array(new SharedArrayBuffer(4));
      const keep = setTimeout(() => console.log('keep-fired'), 5000);
      const res = Atomics.waitAsync(view, 0, 0);
      console.log('async', res.async);
      res.value.then((status) => {
        console.log('notified', status);
        clearTimeout(keep);
      });
      setTimeout(() => {
        Atomics.store(view, 0, 1);
        Atomics.notify(view, 0, 1);
      }, 25);
    `;
    const [oracle1, actual1] = await Promise.all([
      nodeEval(notifyCode),
      runCode(notifyCode, { timeoutMs: 3000 }),
    ]);
    expect(actual1).toEqual({
      stdout: oracle1.stdout,
      stderr: oracle1.stderr,
      exitCode: oracle1.code,
    });

    // 2. Unsettled Atomics.waitAsync alone does NOT hold the loop alive.
    const aloneCode = `
      const view = new Int32Array(new SharedArrayBuffer(4));
      const res = Atomics.waitAsync(view, 0, 0);
      res.value.then(() => console.log('never'));
      console.log('done', res.async);
    `;
    const [oracle3, actual3] = await Promise.all([
      nodeEval(aloneCode),
      runCode(aloneCode, { timeoutMs: 3000 }),
    ]);
    expect(actual3).toEqual({
      stdout: oracle3.stdout,
      stderr: oracle3.stderr,
      exitCode: oracle3.code,
    });
  }, 20_000);

  it('WebAssembly.compile/instantiate and crypto.subtle complete with nothing else pending', async () => {
    const code = `
      WebAssembly.compile(${MIN_WASM}).then((m) => console.log('wasm-compile', m instanceof WebAssembly.Module));
      WebAssembly.instantiate(${MIN_WASM}).then(({ instance }) => console.log('wasm-inst', instance instanceof WebAssembly.Instance));
      crypto.subtle.digest('SHA-256', new Uint8Array([1, 2, 3])).then((buf) => console.log('sha256', buf.byteLength));
    `;
    const [oracle, actual] = await Promise.all([nodeEval(code), runCode(code)]);
    expect(actual.exitCode).toBe(oracle.code);
    expect(actual.stderr).toBe('');
    expect(actual.stdout.trim().split('\n').sort()).toEqual(
      oracle.stdout.trim().split('\n').sort(),
    );
  }, 15_000);

  it('drainFromLaunch (async ESM runFile) drains timers, crypto.subtle, WebAssembly, and unsettled top-level await', async () => {
    const sb = await createSandbox();
    const dir = mkdtempSync(join(tmpdir(), 'rifty-drain-file-'));
    try {
      const asyncEsm = `
        await new Promise((r) => setTimeout(r, 30));
        const [mod, digest] = await Promise.all([
          WebAssembly.compile(${MIN_WASM}),
          crypto.subtle.digest('SHA-256', new Uint8Array([4, 5, 6])),
        ]);
        console.log('esm-ok', mod instanceof WebAssembly.Module, digest.byteLength);
      `;
      await sb.writeFile('ok.mjs', asyncEsm);
      writeFileSync(join(dir, 'ok.mjs'), asyncEsm);
      const [okOracle, okActual] = await Promise.all([
        nodeRun([join(dir, 'ok.mjs')]),
        sb.exec('ok.mjs'),
      ]);
      expect(okActual).toEqual({
        stdout: okOracle.stdout,
        stderr: okOracle.stderr,
        exitCode: okOracle.status,
      });

      const unsettledEsm = `
        console.log('before-unsettled');
        await new Promise((r) => setTimeout(r, 5000).unref());
        console.log('after-unsettled');
      `;
      await sb.writeFile('unsettled.mjs', unsettledEsm);
      writeFileSync(join(dir, 'unsettled.mjs'), unsettledEsm);
      const [unOracle, unActual] = await Promise.all([
        nodeRun([join(dir, 'unsettled.mjs')]),
        sb.exec('unsettled.mjs', { timeoutMs: 3000 }),
      ]);
      expect(unActual.exitCode).toBe(unOracle.status);
      expect(unActual.exitCode).toBe(13);
      expect(unActual.stdout).toBe(unOracle.stdout);
    } finally {
      await sb.destroy();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('multiple concurrent runs/isolates remain isolated and drain cleanly', async () => {
    const cases = [
      "setTimeout(() => console.log('c0'), 40)",
      `crypto.subtle.digest('SHA-256', new Uint8Array([7])).then((b) => console.log('c1', b.byteLength))`,
      `WebAssembly.compile(${MIN_WASM}).then((m) => console.log('c2', m instanceof WebAssembly.Module))`,
      `const v = new Int32Array(new SharedArrayBuffer(4)); const k = setTimeout(() => {}, 5000); Atomics.waitAsync(v, 0, 0).value.then((s) => { console.log('c3', s); clearTimeout(k); }); setTimeout(() => { Atomics.store(v, 0, 1); Atomics.notify(v, 0, 1); }, 30);`,
      'setTimeout(() => process.exit(7), 20)',
    ];
    const results = await Promise.all(cases.map((code) => runCode(code)));
    expect(results).toEqual([
      { stdout: 'c0\n', stderr: '', exitCode: 0 },
      { stdout: 'c1 32\n', stderr: '', exitCode: 0 },
      { stdout: 'c2 true\n', stderr: '', exitCode: 0 },
      { stdout: 'c3 ok\n', stderr: '', exitCode: 0 },
      { stdout: '', stderr: '', exitCode: 7 },
    ]);
  }, 20_000);
});

describe('event-driven drain fault tests in real isolates', () => {
  it('timer cancelled mid-wait exits promptly', async () => {
    const code = `
      const longTimer = setTimeout(() => console.log('long-fired'), 10000);
      setTimeout(() => {
        clearTimeout(longTimer);
        console.log('cancelled');
      }, 25);
    `;
    const [oracle, actual] = await Promise.all([
      nodeEval(code),
      runCode(code, { timeoutMs: 3000 }),
    ]);
    expect(actual).toEqual({ stdout: oracle.stdout, stderr: oracle.stderr, exitCode: oracle.code });
  }, 15_000);

  it('rapid ref/unref oscillation around refCount === 0 preserves exact Node behavior', async () => {
    const code = `
      const t = setTimeout(() => console.log('final-fire'), 40);
      for (let i = 0; i < 50; i++) {
        t.unref();
        t.ref();
      }
      Promise.resolve().then(() => {
        for (let i = 0; i < 20; i++) {
          t.unref();
          t.ref();
        }
        console.log('oscillated', t.hasRef());
      });
    `;
    const [oracle, actual] = await Promise.all([nodeEval(code), runCode(code)]);
    expect(actual).toEqual({ stdout: oracle.stdout, stderr: oracle.stderr, exitCode: oracle.code });
  }, 15_000);

  it('nested overlapping async holds (Wasm + subtle + waitAsync + timers) all complete', async () => {
    const code = `
      const view = new Int32Array(new SharedArrayBuffer(4));
      const events = [];
      const keep = setTimeout(() => events.push('timer-outer'), 90);
      WebAssembly.compile(${MIN_WASM}).then(() => {
        events.push('wasm');
        return crypto.subtle.digest('SHA-256', new Uint8Array([9]));
      }).then((buf) => {
        events.push('subtle-' + buf.byteLength);
      });
      Atomics.waitAsync(view, 0, 0).value.then((s) => {
        events.push('wait-' + s);
      });
      setTimeout(() => {
        events.push('timer-inner');
        Atomics.store(view, 0, 1);
        Atomics.notify(view, 0, 1);
      }, 15);
      process.on('beforeExit', () => {
        console.log(events.sort().join(','));
      });
      void keep;
    `;
    const [oracle, actual] = await Promise.all([nodeEval(code), runCode(code)]);
    expect(actual).toEqual({ stdout: oracle.stdout, stderr: oracle.stderr, exitCode: oracle.code });
    expect(actual.stdout).toBe('subtle-32,timer-inner,timer-outer,wait-ok,wasm\n');
  }, 20_000);

  it('failing async WebAssembly.compile keeps drain confirmation on timers phase and surfaces CompileError', async () => {
    const badWasm =
      'globalThis.p = WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 99, 0, 0, 0]));';
    const [oracle, actual, stats] = await Promise.all([
      nodeEval(badWasm),
      runCode(badWasm),
      measureGuestTimers({ kind: 'eval', code: badWasm }),
    ]);
    expect(oracle.code).toBe(1);
    expect(actual.exitCode).toBe(1);
    expect(actual.stderr).toContain('CompileError');
    // Drain ticks must stay on timers phase (1ms), never 0ms setImmediate that outruns rejection delivery.
    expect(stats.zeroStarts).toBe(0);
    expect(stats.timerStarts).toBeLessThanOrEqual(6);
  }, 20_000);

  it('caught self-signal (process.kill) racing with setImmediate runs before beforeExit (repeated parity)', async () => {
    const cases = [
      `
        process.on('SIGINT', () => console.log('sig'));
        setTimeout(() => setImmediate(() => {
          process.kill(process.pid, 'SIGINT');
          setImmediate(() => console.log('imm'));
        }), 5);
        process.on('beforeExit', () => console.log('be'));
      `,
      `
        process.on('SIGTERM', () => {
          console.log('sig');
          process.removeAllListeners('SIGTERM');
        });
        process.kill(process.pid, 'SIGTERM');
        setImmediate(() => console.log('imm'));
        process.on('beforeExit', () => console.log('be'));
      `,
    ];
    for (const code of cases) {
      const oracle = await nodeEval(code);
      expect(oracle.code).toBe(0);
      expect(oracle.stdout.trim().split('\n').sort()).toEqual(['be', 'imm', 'sig']);
      for (let i = 0; i < 15; i++) {
        const actual = await runCode(code);
        expect(actual.exitCode, `iter ${i}`).toBe(0);
        expect(actual.stdout.trim().split('\n').sort(), `iter ${i}`).toEqual(['be', 'imm', 'sig']);
      }
    }
  }, 40_000);

  it('FinalizationRegistry callback unhandled rejection wakes a parked isolate before a long timer (Node parity)', async () => {
    const code = `
      let fired = false;
      const reg = new FinalizationRegistry(() => {
        if (fired) return;
        fired = true;
        console.log('fin');
        globalThis.r = Promise.reject(new Error('fin-rej'));
      });
      function register() {
        for (let i = 0; i < 16; i++) reg.register(new Uint8Array(1024 * 1024), i);
      }
      register();
      setTimeout(() => console.log('KEEP'), 1500);
      setTimeout(() => {
        for (let i = 0; i < 256; i++) {
          const a = new Uint8Array(1024 * 1024);
          a[0] = i;
        }
      }, 5);
    `;
    const [oracle, actual] = await Promise.all([
      nodeEval(code),
      runCode(code, { memoryLimitMb: 128 }),
    ]);
    expect(oracle.code).toBe(1);
    expect(oracle.stdout).toBe('fin\n');
    expect(actual.exitCode).toBe(1);
    expect(actual.stdout).toBe('fin\n');
    expect(actual.stderr).toContain('fin-rej');
  }, 20_000);
});
