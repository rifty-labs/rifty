import { Session } from 'node:inspector/promises';
import { publishKernelEntryBootstrap } from '@riftydev/kernel';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { NODE_ENTRY_BOOTSTRAP_PROTOCOL } from '../builtins/node-entry-runtime-config.ts';
import { NodeProcess } from '../builtins/process.ts';
import { kernelThreadPort } from '../builtins/worker_threads-kernel.ts';
import { installCloneAdmission } from './clone-admission.ts';
import { assertCloneable, markAsUncloneable } from './clone-marks.ts';

const session = new Session();
beforeAll(async () => {
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.startPreciseCoverage', { callCount: true });
  markAsUncloneable({});
});
afterAll(() => session.disconnect());

/** Calls of `clone-marks.ts` functions during `run`. */
async function callsIn(run: () => void): Promise<(name: string) => number> {
  await session.post('Profiler.takePreciseCoverage');
  run();
  const { result } = await session.post('Profiler.takePreciseCoverage');
  const functions = result.find((script) =>
    script.url.endsWith('/internal/clone-marks.ts'),
  )?.functions;
  return (name) => functions?.find((fn) => fn.functionName === name)?.ranges[0]?.count ?? 0;
}

const VITE_MESSAGE = {
  type: 'custom',
  event: 'vite:invoke',
  data: { id: 'send:1', name: 'fetchModule', data: ['/src/a.ts', null, { cached: true }] },
};

it('clone admission probes the Map once and no view pays a throwing brand check', async () => {
  const bytes = new Uint8Array(32);
  const graph = new Map([[bytes, [new DataView(bytes.buffer), new Uint32Array(bytes.buffer)]]]);
  const calls = await callsIn(() => assertCloneable(graph));
  expect(calls('branded')).toBe(1);
});

it('an ordinary object pays the two brands its walk needs: Map and Set', async () => {
  const calls = await callsIn(() => assertCloneable(VITE_MESSAGE));
  expect(calls('branded')).toBe(3 * 2);
});

it('a String object is one value, not its characters', async () => {
  const calls = await callsIn(() => assertCloneable(new String('x'.repeat(1000))));
  expect(calls('walk')).toBe(1);
});

it("a thread's message is checked once", async () => {
  publishKernelEntryBootstrap({
    protocol: NODE_ENTRY_BOOTSTRAP_PROTOCOL,
    payload: {
      hostRuntime: { RIFTY_KERNEL_WORKER_URL: 'kernel.js' },
      launch: { kind: 'worker-thread', outputs: [0, 0], remoteFs: true, threadId: 7 },
    },
  });
  const ipc = new MessageChannel();
  const stdin = new MessageChannel();
  const output = { write: () => {} };
  const process = new NodeProcess({
    pid: 3,
    ppid: 2,
    argv: ['rifty', '/w.mjs'],
    env: {},
    cwd: '/',
    stdio: { stdout: output, stderr: output, stdin: stdin.port1, ipc: ipc.port1 },
  });
  installCloneAdmission();
  const port = kernelThreadPort(process, () => {});
  const arrived = new Promise((resolve) => {
    ipc.port2.onmessage = (event) => resolve(event.data);
  });
  const calls = await callsIn(() => port.postMessage(VITE_MESSAGE));
  expect(calls('assertCloneable')).toBe(1);
  expect(await arrived).toEqual({ kind: 'ipc:message', payload: [VITE_MESSAGE] });
  for (const { port1, port2 } of [ipc, stdin]) {
    port1.close();
    port2.close();
  }
  publishKernelEntryBootstrap(null);
});
