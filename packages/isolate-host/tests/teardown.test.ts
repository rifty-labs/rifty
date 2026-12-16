/**
 * A worker starts neither V8 job whose post to a disposed isolate deadlocked it (issue #740,
 * `backlog/distribution/isolate-host-worker-deadlock-isolate-teardown`; the third, wasm code GC:
 * `wasm-code-gc.test.ts`). Observed, never raced: Node's native platform log names each V8 call
 * site. Control: a bare isolated-vm process starts both. Each process creates its root isolate
 * before JS runs, so before the flags, and one guest isolate after it.
 */
import { createRequire } from 'node:module';
import { beforeAll, expect, it } from 'vitest';
import { nodeRun } from './support.ts';
import { Wire } from './wire.ts';

const COMPILE = 'WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]))';
let bare: string;
let worker = '';

beforeAll(async () => {
  const ivm = createRequire(import.meta.url).resolve('isolated-vm');
  // An idle isolated-vm isolate needs an entry to run its foreground tasks.
  const driver = `const ivm = require(${JSON.stringify(ivm)});
    const iso = new ivm.Isolate({ memoryLimit: 64 });
    const ctx = iso.createContextSync();
    ctx.evalSync('globalThis.done = false; ${COMPILE}.then(() => done = true)');
    async function pump() {
      if (await ctx.eval('done')) { console.log('compiled'); iso.dispose(); }
      else setImmediate(pump);
    }
    pump();`;
  const control = await nodeRun(['--no-node-snapshot', '-e', driver], {
    env: { NODE_DEBUG_NATIVE: 'PLATFORM_MINIMAL' },
  });
  expect([control.status, control.stdout]).toEqual([0, 'compiled\n']);
  bare = control.stderr;

  const wire = new Wire([], { platform: true });
  wire.child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    worker += chunk;
  });
  try {
    wire.run(1, `${COMPILE}.then(() => console.log('compiled'))`, 64);
    await wire.left(1);
  } finally {
    wire.child.stdin?.end();
    await wire.ended();
  }
  expect(wire.trace()).toEqual(['output:1=compiled\n', 'exit:1=0', 'gone:1']);
}, 30_000);

it('creates a concurrent Sparkplug job for the root only', () => {
  // Positive witness: stderr carried platform job logs from both the root and the guest isolate.
  expect(bare.match(/MaglevConcurrentDispatcher@/g)).toHaveLength(2);
  expect(worker.match(/MaglevConcurrentDispatcher@/g)).toHaveLength(2);
  expect(bare.match(/ConcurrentBaselineCompiler@/g)).toHaveLength(2);
  expect(worker.match(/ConcurrentBaselineCompiler@/g)).toHaveLength(1);
});

it('keeps the async wasm decode off the platform worker threads', () => {
  expect(bare).toContain('StartBackgroundTask@');
  // Positive witness: stderr carried the guest's wasm compilation logs before the worker exited.
  expect(worker).toContain('InitCompileJob@');
  expect(worker).not.toContain('StartBackgroundTask@');
});
