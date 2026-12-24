/**
 * ADR-0647: the host's side of a `worker_threads` Worker. The host's Worker is the one stand-in
 * (Node has no DOM Worker); the creator's ProcessManager, the request, ports and rings are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
      if (request !== null) requests.push(request);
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
  handle.stderr().on('data', (chunk) => {
    text += new TextDecoder().decode(chunk as Uint8Array);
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
    await vi.waitFor(() => expect(threads.size).toBe(0));
    expect(worker.terminated).toBe(1);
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
    await vi.waitFor(() => expect([outer.terminated, workers[2]?.terminated]).toEqual([1, 1]));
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

  it("a thread's own end ends the threads it started, its creator not asked", () => {
    start();
    const [outer] = workers as [HostRealmWorker];
    outer.post({
      host: { ...(requests[0] as HostWorkerRequest), events: new MessageChannel().port1 },
    });
    outer.post({ host: null });
    expect([outer.terminated, workers[1]?.terminated]).toEqual([0, 1]);
  });

  it("a refusal of the host is the thread's 'peererror' with its reason; siblings live on", async () => {
    const manager = new ProcessManager();
    const identity = { pid: 41, ppid: 7 };
    manager.spawnWorkerThread(spec, identity);
    setWorkerFactoryForTests(() => {
      throw new Error('no more Workers');
    });
    const refused = manager.spawnWorkerThread(spec, identity);
    const error = await new Promise((resolve) => refused.once('peererror', resolve));
    expect(error).toMatchObject({ message: 'no more Workers' });
    await vi.waitFor(() => expect(threads.size).toBe(1));
    expect(workers[0]?.terminated).toBe(0);
  });

  it('a thread that fails takes no sibling with it', async () => {
    const manager = new ProcessManager();
    const identity = { pid: 41, ppid: 7 };
    manager.spawnWorkerThread(spec, identity);
    const failed = manager.spawnWorkerThread(spec, identity);
    const ended = new Promise((resolve) => failed.once('exit', resolve));
    workers[1]?.listeners.get('error')?.({
      message: 'the Worker script did not load',
      preventDefault() {},
    } as unknown as MessageEvent);
    expect(await ended).toBe(1);
    await vi.waitFor(() => expect(threads.size).toBe(1));
    expect(workers[0]?.terminated).toBe(0);
  });
});
