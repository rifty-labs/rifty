/** ADR-0747, a thread without isolation as its creator holds it. `Worker` is an absent browser API in Node. */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { noCoiWorkerThreadsBuiltins } from '../builtins/groups/worker-threads-no-coi.ts';
import { setActiveNodeProcessBootstrap } from '../builtins/process-bootstrap-identity.ts';
import {
  readNodeProcessTerminal,
  resetNodeProcessExit,
} from '../builtins/process-lifecycle-events.ts';
import { riftyProcess } from '../builtins/process.ts';
import { Worker } from '../builtins/worker_threads.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { endProgramThreads } from '../internal/group-hooks.ts';
import { setNoCoiChildTransport } from './no-coi-child-transport.ts';

const TOOLCHAIN = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');
const made: HostWorker[] = [];
class HostWorker extends EventTarget {
  terminated = false;
  constructor() {
    super();
    made.push(this);
  }
  terminate(): void {
    this.terminated = true;
  }
}

beforeAll(() => {
  vi.stubGlobal('Worker', HostWorker);
  Object.defineProperty(globalThis, TOOLCHAIN, { value: true, configurable: true });
  setNoCoiChildTransport({
    endpoint: 'https://h/__rifty_sync_fs/s?answers=marked',
    workerUrl: '/c.js',
  });
  noCoiWorkerThreadsBuiltins.install?.();
  setActiveNodeProcessBootstrap(riftyProcess);
});
afterEach(() => {
  endProgramThreads();
  made.length = 0;
});
afterAll(() => {
  Reflect.deleteProperty(globalThis, TOOLCHAIN);
  vi.unstubAllGlobals();
});

/** (import "e" "s" (func)) (func (export "r") call 0) */
const underWebAssembly = (glue: () => void): void => {
  const bytes = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 101, 1, 115, 0, 0, 3, 2, 1, 0, 7, 5,
    1, 1, 114, 0, 1, 10, 6, 1, 4, 0, 16, 0, 11,
  ]);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { s: glue } });
  (exports.r as () => void)();
};

it('the end of its program ends it in the call, tells it nothing and lets the loop go', async () => {
  const before = activeRefs();
  const worker = new Worker('/thread.js', { stdout: true, stderr: true });
  const told: unknown[] = [];
  for (const event of ['message', 'error', 'exit'] as const)
    worker.on(event, (value) => told.push([event, value]));
  expect(activeRefs()).toBeGreaterThan(before);
  endProgramThreads();
  // A hold left would tell the owner that the program still runs: it would be replaced each time.
  expect([activeRefs(), made.map(({ terminated }) => terminated)]).toEqual([before, [true]]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(told).toEqual([]);
});

it('a `terminate()` its program does not live to hear of holds nothing and tells nothing', async () => {
  const before = activeRefs();
  const worker = new Worker('/thread.js', { stdout: true, stderr: true });
  worker.unref();
  const told: unknown[] = [];
  worker.on('exit', (code) => told.push(code));
  // It refs the thread again until its 'exit'.
  void worker.terminate();
  expect(activeRefs()).toBeGreaterThan(before);
  endProgramThreads();
  expect([activeRefs(), made.map(({ terminated }) => terminated)]).toEqual([before, [true]]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(told).toEqual([]);
});

it.each([
  ['a Worker that does not load', '/thread.js'],
  ['a `data:` entry', new URL('data:text/javascript,0')],
])("%s holds nothing where its 'error' ends the process", async (_what, entry) => {
  const before = activeRefs();
  const HostProcess = globalThis.process;
  // The signal `exit()` throws leaves the listener, as in a Worker: here it is the host's to take.
  const runner = HostProcess.listeners('uncaughtException');
  HostProcess.removeAllListeners('uncaughtException');
  const thrown = new Promise<unknown>((resolve) => HostProcess.once('uncaughtException', resolve));
  globalThis.process = riftyProcess as unknown as typeof process;
  try {
    const worker = new Worker(entry, { stdout: true, stderr: true });
    const heard = new Promise<void>((resolve) =>
      worker.on('error', () => {
        resolve();
        riftyProcess.exit(1);
      }),
    );
    made[0]?.dispatchEvent(Object.assign(new Event('error'), { message: 'failed to load' }));
    await heard;
    expect(await thrown).toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 1 });
    endProgramThreads();
    expect(activeRefs()).toBe(before);
  } finally {
    resetNodeProcessExit(riftyProcess);
    globalThis.process = HostProcess;
    HostProcess.removeAllListeners('uncaughtException');
    for (const listener of runner) HostProcess.on('uncaughtException', listener);
  }
});

it("a Worker that does not load is the realm's own error, whatever `Error` the program has", async () => {
  const before = activeRefs();
  const HostError = Error;
  const worker = new Worker('/thread.js', { stdout: true, stderr: true });
  const failed = new Promise<unknown>((resolve) => worker.on('error', resolve));
  const exited = new Promise<unknown>((resolve) => worker.on('exit', resolve));
  globalThis.Error = class extends HostError {
    override message = 'fake';
  } as unknown as ErrorConstructor;
  try {
    made[0]?.dispatchEvent(Object.assign(new Event('error'), { message: 'failed to load' }));
    expect(await failed).toMatchObject({ message: 'failed to load' });
  } finally {
    globalThis.Error = HostError;
  }
  expect([await exited, activeRefs()]).toEqual([1, before]);
});

it('a `URL` that throws starts no Worker it would lose', () => {
  const HostURL = URL;
  let parsed = 0;
  globalThis.URL = class extends HostURL {
    constructor(url: string | URL, base?: string | URL) {
      super(url, base);
      parsed += 1;
      throw new Error('fake');
    }
  } as typeof URL;
  try {
    const worker = new Worker('/thread.js', { stdout: true, stderr: true });
    worker.on('error', () => {});
  } finally {
    globalThis.URL = HostURL;
  }
  endProgramThreads();
  expect([parsed, made.map(({ terminated }) => terminated)]).toEqual([0, [true]]);
});

it("a program's own error in a message is its own, whatever it says of itself", () => {
  const worker = new Worker('/thread.js', { stdout: true, stderr: true });
  const mine = [
    { feature: 'worker_threads.Worker.shared-memory' },
    {
      get feature() {
        throw new Error('read');
      },
    },
  ];
  const caught: unknown[] = [];
  underWebAssembly(() => {
    for (const error of mine)
      try {
        worker.postMessage({
          get x() {
            throw error;
          },
        });
      } catch (thrown) {
        caught.push(thrown);
      }
    worker.postMessage('goes on');
  });
  expect(caught.map((thrown, i) => thrown === mine[i])).toEqual([true, true]);
  expect(readNodeProcessTerminal()).toBeNull();
});
