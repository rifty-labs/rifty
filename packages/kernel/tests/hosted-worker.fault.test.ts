/**
 * ADR-0647: the host's side of a `worker_threads` Worker. The host's Worker is the one stand-in
 * (Node has no DOM Worker); the creator's ProcessManager, the request, ports and rings are real.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostWorker } from '../src/hosted-worker.ts';
import { ProcessManager, type WorkerProcessHandle } from '../src/process-manager.ts';
import {
  type HostWorkerRequest,
  KERNEL_PROCESS_SPEC_KEY,
  hasSpawnedWorker,
  publishKernelProcessSpec,
} from '../src/shared-globals.ts';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  setKernelWorkerUrl,
  setWorkerFactoryForTests,
} from '../src/spawn-worker.ts';
import type { WorkerInitMessage } from '../src/worker-entry.ts';
import { sealWorkerOutput, workerOutputAttestation } from '../src/worker-stdio-drain.ts';

type Listener = (ev: MessageEvent) => void;

class HostRealmWorker implements WorkerLike {
  readonly listeners = new Map<string, Listener>();
  init: WorkerInitMessage | undefined;
  terminated = 0;
  postMessage(init: unknown): void {
    this.init = init as WorkerInitMessage;
  }
  terminate(): void {
    this.terminated += 1;
  }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, listener);
  }
  removeEventListener(): void {}
  /** The thread's realm posts on its global channel. */
  post(frame: object): void {
    const state = this.spec.outputState;
    this.listeners.get('message')?.({
      data: { ...frame, attestation: workerOutputAttestation(state) },
    } as MessageEvent);
  }
  get spec() {
    if (this.init === undefined) throw new Error('not started');
    return this.init.spec;
  }
}

const PLACE = { pid: 41, ppid: 7, relayed: false, admit: undefined };
const spec = {
  entry: { kind: 'source' as const, code: 'void 0;', sourceUrl: '/t.js' },
  argv: ['rifty', '/t.js'],
  env: {},
  cwd: '/workspace',
  serve: true,
};

let workers: HostRealmWorker[];
let threads: Set<() => void>;
let requests: HostWorkerRequest[];
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  workers = [];
  threads = new Set();
  requests = [];
  setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
  setWorkerFactoryForTests(() => {
    const worker = new HostRealmWorker();
    workers.push(worker);
    return worker;
  });
  const { port1 } = new MessageChannel();
  const output = { write: () => {} } as never;
  publishKernelProcessSpec({
    pid: 41,
    ppid: 7,
    argv: ['rifty'],
    env: {},
    cwd: '/workspace',
    stdio: { stdout: output, stderr: output, stdin: port1, ipc: port1 },
    hostWorker: (request) => {
      requests.push(request);
      hostWorker(request, threads, PLACE);
    },
  });
  port1.close();
});

afterEach(() => {
  for (const end of [...threads]) end();
  Reflect.deleteProperty(globalThis, KERNEL_PROCESS_SPEC_KEY);
  clearWorkerFactoryForTests();
  clearKernelWorkerUrl();
  clearKernelDispatcher();
});

function start(): { handle: WorkerProcessHandle; ended: Promise<unknown[]>; stderr: () => string } {
  const handle = new ProcessManager().spawnWorkerThread(spec, {
    pid: 41,
    ppid: 7,
  }) as WorkerProcessHandle;
  let text = '';
  handle.stderr().on('data', (chunk: Uint8Array) => {
    text += new TextDecoder().decode(chunk);
  });
  const ended = new Promise<unknown[]>((resolve) => {
    handle.once('exit', (...outcome: unknown[]) => resolve(outcome));
  });
  return { handle, ended, stderr: () => text };
}

describe('a hosted worker_threads Worker', () => {
  it('is constructed by the host in the constructing call; the creator nests none', () => {
    start();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.spec).toMatchObject({ pid: 41, ppid: 7, relayed: false });
    expect(hasSpawnedWorker()).toBe(false);
  });

  it('its attested exit reaches the creator, which has the host end it', async () => {
    const { ended } = start();
    const [worker] = workers as [HostRealmWorker];
    sealWorkerOutput(worker.spec.outputState);
    worker.post({ type: 'exit', code: 5 });
    expect((await ended)[0]).toBe(5);
    await settle();
    expect(worker.terminated).toBe(1);
    expect(threads.size).toBe(0);
  });

  it('terminate() ends it and the threads it started', async () => {
    const { handle, ended } = start();
    const [outer] = workers as [HostRealmWorker];
    start();
    outer.post({
      host: { ...(requests[1] as HostWorkerRequest), events: new MessageChannel().port1 },
    });
    expect(workers).toHaveLength(3);
    handle.kill('SIGKILL');
    expect(await ended).toEqual([null, 'SIGKILL']);
    await settle();
    expect([outer.terminated, workers[2]?.terminated]).toEqual([1, 1]);
    // The creator's second thread is its own.
    expect(workers[1]?.terminated).toBe(0);
  });

  it('a thread whose creator has ended is not started by a late request', () => {
    start();
    const [outer] = workers as [HostRealmWorker];
    for (const end of [...threads]) end();
    outer.post({
      host: { ...(requests[0] as HostWorkerRequest), events: new MessageChannel().port1 },
    });
    expect(workers).toHaveLength(1);
  });

  it("a request cannot name another process: the host's pid for the creator wins", () => {
    const { port1 } = new MessageChannel();
    const init = { type: 'init', spec: {} };
    start();
    Object.assign(init.spec, workers[0]?.spec, { pid: 2, ppid: 1, relayed: true });
    hostWorker({ init, transfer: [], events: port1 }, threads, PLACE);
    expect(workers[1]?.spec).toMatchObject({ pid: 41, ppid: 7, relayed: false });
  });

  it('a refusal of the host fails the thread with its reason', async () => {
    setWorkerFactoryForTests(() => {
      throw new Error('no more Workers');
    });
    const { ended, stderr } = start();
    expect((await ended)[0]).toBe(1);
    expect(stderr()).toContain('worker_threads host: Error: no more Workers');
    await settle();
    expect(threads.size).toBe(0);
  });
});
