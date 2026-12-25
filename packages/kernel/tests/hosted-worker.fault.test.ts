/**
 * ADR-0647: a Worker the host starts for another realm, a `worker_threads` thread or a child process.
 * The host's Worker is the one stand-in (Node has no DOM Worker); the creator's ProcessManager, the
 * host's, the request, ports and rings are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostInput } from '../src/hosted-input.ts';
import { type HostedWorkers, hostWorker, serveHostedWorkers } from '../src/hosted-worker.ts';
import { getKernelDispatcher, getKernelHandlers } from '../src/ipc/kernel-dispatcher.ts';
import { SabRing, createSabRing } from '../src/ipc/sab-ring.ts';
import { SyncRpcDispatcher } from '../src/ipc/sync-dispatch.ts';
import type { SyncRpcCallerContext } from '../src/ipc/sync-handlers.ts';
import { decodeReply, encodeBinaryRequest, encodeRequest } from '../src/ipc/sync-rpc.ts';
import {
  ProcessManager,
  type WorkerProcessHandle,
  installProcessFederation,
} from '../src/process-manager.ts';
import { signalBit } from '../src/process-signals.ts';
import {
  type HostWorkerRequest,
  KERNEL_PROCESS_SPEC_KEY,
  KERNEL_REALM_ENDING_KEY,
  KERNEL_SYNC_BINARY_CALL_KEY,
  KERNEL_SYNC_CALL_KEY,
  type KernelProcessSpec,
  type KernelSyncApi,
  markRealmEnding,
  publishKernelProcessSpec,
  publishKernelSyncApi,
  readKernelProcessSpec,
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
import { borrowWorkerInput } from '../src/worker-stdin-rpc.ts';
import {
  announceWorkerReport,
  sealWorkerOutput,
  signalledBy,
  workerOutputAttestation,
} from '../src/worker-stdio-drain.ts';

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

const PLACE = { pid: 41, ppid: 7, context: {} };
const spec = {
  entry: { kind: 'source' as const, code: 'void 0;', sourceUrl: '/t.js' },
  argv: ['rifty', '/t.js'],
  env: {},
  cwd: '/workspace',
  serve: true,
};

let workers: HostRealmWorker[];
let threads: HostedWorkers;
let requests: HostWorkerRequest[];

beforeEach(() => {
  workers = [];
  threads = new Map();
  requests = [];
  setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
  setWorkerFactoryForTests(() => {
    const worker = new HostRealmWorker();
    workers.push(worker);
    return worker;
  });
  // The creator's ring: its calls are answered in the call.
  const creator = {};
  serveHostedWorkers(creator, threads);
  publishKernelSyncApi({
    call: (method, payload) => getKernelHandlers().dispatch({ method, payload }, creator),
    callBinary: () => undefined,
  } as KernelSyncApi);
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
  for (const end of [...threads.values()]) end?.();
  for (const key of [
    KERNEL_PROCESS_SPEC_KEY,
    KERNEL_SYNC_CALL_KEY,
    KERNEL_SYNC_BINARY_CALL_KEY,
    KERNEL_REALM_ENDING_KEY,
  ])
    Reflect.deleteProperty(globalThis, key);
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
    expect(workers[0]?.spec).toMatchObject({ pid: 41, ppid: 7 });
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

  it('terminate() ends it in the call: what it held at the host is free at once', () => {
    const { handle } = start();
    start();
    const [thread] = workers as [HostRealmWorker];
    handle.kill('SIGKILL');
    expect(workers.map(({ terminated }) => terminated)).toEqual([1, 0]);
    // Its ring is no longer served: the locks and handles of its calls go with that.
    const ring = SabRing.attach(thread.spec.syncRing, thread.spec.payloadCapacity as number);
    ring.writeRequest(new Uint8Array(1));
    getKernelDispatcher().pumpAttached();
    expect(ring.readRequest()).not.toBeNull();
  });

  it('in a host committed to its own end, terminate() releases: its end ends the Worker (ADR-0548)', () => {
    const { handle } = start();
    start();
    const [thread] = workers as [HostRealmWorker];
    markRealmEnding();
    handle.kill('SIGKILL');
    expect(workers.map(({ terminated }) => terminated)).toEqual([0, 0]);
    const ring = SabRing.attach(thread.spec.syncRing, thread.spec.payloadCapacity as number);
    ring.writeRequest(new Uint8Array(1));
    getKernelDispatcher().pumpAttached();
    expect(ring.readRequest()).not.toBeNull();
  });

  it('terminate() that overtakes the request: the host starts no Worker', () => {
    const late: (HostWorkerRequest | null)[] = [];
    const spec41 = readKernelProcessSpec() as KernelProcessSpec;
    Reflect.deleteProperty(globalThis, KERNEL_PROCESS_SPEC_KEY);
    publishKernelProcessSpec({ ...spec41, hostWorker: (request) => void late.push(request) });
    const { handle } = start();
    handle.kill('SIGKILL');
    for (const request of late) hostWorker(request, threads, PLACE);
    expect([late.length, workers.length, threads.size]).toEqual([1, 0, 0]);
  });

  it('a thread whose creator has ended is not started by a late request', () => {
    start();
    const [outer] = workers as [HostRealmWorker];
    for (const end of [...threads.values()]) end?.();
    outer.post({
      host: { ...(requests[0] as HostWorkerRequest), events: new MessageChannel().port1 },
    });
    expect(workers).toHaveLength(1);
  });

  it('a call to end a thread that has ended does not let its queued request in', () => {
    const { handle } = start();
    const [outer] = workers as [HostRealmWorker];
    hostWorker(null, threads, PLACE);
    handle.kill('SIGKILL');
    expect(threads.size).toBe(0);
    outer.post({
      host: { ...(requests[0] as HostWorkerRequest), events: new MessageChannel().port1 },
    });
    expect(workers).toHaveLength(1);
  });

  it("a request cannot name another process: the host's pid for the creator wins", () => {
    const { port1 } = new MessageChannel();
    const init = { type: 'init', spec: {} };
    start();
    Object.assign(init.spec, workers[0]?.spec, { pid: 2, ppid: 1 });
    hostWorker({ id: 0, init, transfer: [], events: port1 }, threads, PLACE);
    expect(workers[1]?.spec).toMatchObject({ pid: 41, ppid: 7 });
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

describe('a hosted child process', () => {
  let root: ProcessManager;
  /** The program that spawns, as the host sees it and as its own realm does. */
  let program: WorkerProcessHandle;
  let guest: ProcessManager;

  beforeEach(async () => {
    root = new ProcessManager();
    const register = vi.spyOn(getKernelHandlers(), 'register');
    installProcessFederation(root);
    const answers = new Map(register.mock.calls.map(([method, answer]) => [method, answer]));
    register.mockRestore();
    program = root.spawnWorker('node', spec) as WorkerProcessHandle;
    const [realm] = workers as [HostRealmWorker];
    let context: SyncRpcCallerContext | undefined;
    getKernelDispatcher().register('test.whoami', (_payload, caller) => {
      context = caller;
      return null;
    });
    await ask(realm, 'test.whoami', null);
    // What the program's ring carries, answered in the call: one thread cannot wait for itself.
    publishKernelSyncApi({
      call: (method: string, payload: unknown) =>
        answers.has(method)
          ? answers.get(method)?.(payload, context)
          : getKernelHandlers().dispatch({ method, payload }, context),
      callBinary: () => {},
    } as never);
    publishKernelProcessSpec({
      pid: program.pid,
      ppid: 1,
      argv: ['rifty'],
      env: {},
      cwd: '/workspace',
      stdio: {} as never,
      hostWorker: (request) => realm.post({ host: request }),
    });
    guest = new ProcessManager();
  });

  afterEach(() => {
    program.kill('SIGKILL');
    Reflect.deleteProperty(globalThis, KERNEL_SYNC_CALL_KEY);
    Reflect.deleteProperty(globalThis, KERNEL_SYNC_BINARY_CALL_KEY);
  });

  async function ask(realm: HostRealmWorker, method: string, payload: unknown): Promise<unknown> {
    const ring = SabRing.attach(realm.spec.syncRing, realm.spec.payloadCapacity);
    ring.writeRequest(encodeRequest({ method, payload }));
    const reply = decodeReply(await ring.waitReplyAsync(5_000));
    if (!reply.ok) throw new Error(reply.error?.message);
    return reply.value;
  }

  function spawn(options: object = {}): { handle: WorkerProcessHandle; realm: HostRealmWorker } {
    const handle = guest.spawnWorker('node', { ...spec, ...options }, program.pid, {
      federated: true,
    }) as WorkerProcessHandle;
    return { handle, realm: workers.at(-1) as HostRealmWorker };
  }

  /** What the browser reports of an error nothing in its realm caught. */
  function fail(realm: HostRealmWorker, message: string): void {
    const event = { message: `Uncaught Error: ${message}`, preventDefault() {} };
    realm.listeners.get('error')?.(event as unknown as MessageEvent);
  }

  it("is the host's process from the constructing call on, under the pid of its ledger", () => {
    const { handle, realm } = spawn();
    expect(workers).toHaveLength(2);
    expect(realm.spec).toMatchObject({ pid: handle.pid, ppid: program.pid });
    expect(root.snapshot()).toContainEqual({
      pid: handle.pid,
      ppid: program.pid,
      command: 'node',
    });
  });

  it('SIGKILL ends it in the call, its parent not asked; the pid stays until the parent took it', async () => {
    const { handle, realm } = spawn();
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    expect(root.signal(handle.pid, 'SIGKILL')).toBe('ok');
    expect(realm.terminated).toBe(1);
    expect(root.signal(handle.pid, null)).toBe('ok');
    expect(await closed).toEqual([null, 'SIGKILL']);
    await vi.waitFor(() => expect(root.signal(handle.pid, null)).toBe('ESRCH'));
    expect(realm.terminated).toBe(1);
  });

  it('a signal it says it catches is delivered to it; any other ends it', async () => {
    const { handle, realm } = spawn();
    const seen: unknown[] = [];
    const control = realm.spec.hostControl as MessagePort;
    control.onmessage = ({ data }) => seen.push(data);
    await ask(realm, 'process.caught-signals', { mask: signalBit('SIGTERM') });
    expect(handle.signal('SIGTERM')).toBe(true);
    await vi.waitFor(() =>
      expect(seen).toContainEqual({ kind: 'control:signal', signal: 'SIGTERM' }),
    );
    expect(realm.terminated).toBe(0);
    expect(root.signal(handle.pid, 'SIGHUP')).toBe('ok');
    expect(realm.terminated).toBe(1);
    await vi.waitFor(() => expect(handle.signalCode).toBe('SIGHUP'));
  });

  it('its own end ends it, its parent not asked: what it held is free; the parent settles it', async () => {
    const { handle, realm } = spawn();
    sealWorkerOutput(realm.spec.outputState);
    realm.spec.stdio.ipc.postMessage({ kind: 'control:self-exit', code: 3 });
    realm.post({ host: null });
    expect(realm.terminated).toBe(1);
    expect(root.signal(handle.pid, null)).toBe('ok');
    await vi.waitFor(() => expect(handle.exitCode).toBe(3));
    await vi.waitFor(() => expect(root.signal(handle.pid, null)).toBe('ESRCH'));
  });

  it('its own end ends what the host started for it: a command its thread runs synchronously', async () => {
    const { handle, realm } = spawn();
    const command = root.spawnWorker('node', spec, handle.pid);
    const started = workers.at(-1) as HostRealmWorker;
    const beside = root.spawnWorker('node', spec, program.pid);
    sealWorkerOutput(realm.spec.outputState);
    realm.spec.stdio.ipc.postMessage({ kind: 'control:self-exit', code: 3 });
    realm.post({ host: null });
    expect(started.terminated).toBe(1);
    await vi.waitFor(() => expect(root.signal(command.pid, null)).toBe('ESRCH'));
    await vi.waitFor(() => expect(handle.exitCode).toBe(3));
    expect(root.signal(beside.pid, null)).toBe('ok');
  });

  it('an entry that throws ends it, its parent not asked; the parent settles it', async () => {
    const { handle, realm } = spawn();
    const exited = new Promise((resolve) => handle.once('exit', resolve));
    sealWorkerOutput(realm.spec.outputState);
    realm.post({ type: 'exit', code: 1 });
    expect(realm.terminated).toBe(1);
    expect(await exited).toBe(1);
  });

  it('an uncaught error ends it, its parent not asked, a write cut short or not', async () => {
    const { handle, realm } = spawn();
    let text = '';
    handle.stderr().on('data', (chunk) => {
      text += new TextDecoder().decode(chunk as Uint8Array);
    });
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    // Its thread runs on until it is stopped: here, inside a write.
    new Int32Array(realm.spec.outputState)[1] = 1;
    fail(realm, 'boom');
    expect(realm.terminated).toBe(1);
    expect(await closed).toEqual([1, null]);
    expect(text).toBe('Uncaught Error: boom\n');
  });

  it('a signal that overtakes its start: it never runs, and its parent takes that signal', async () => {
    const own = readKernelProcessSpec() as KernelProcessSpec;
    const late: (HostWorkerRequest | null)[] = [];
    publishKernelProcessSpec({ ...own, hostWorker: (request) => void late.push(request) });
    const { handle } = spawn();
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    expect(handle.signal('SIGTERM')).toBe(true);
    for (const request of late) own.hostWorker?.(request);
    expect(workers).toHaveLength(1);
    expect(await closed).toEqual([null, 'SIGTERM']);
    await vi.waitFor(() => expect(root.signal(handle.pid, null)).toBe('ESRCH'));
  });

  it("a signal it took stays its end, though it exits with its own child's end meanwhile", async () => {
    const { handle, realm } = spawn();
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    const reserve = { ppid: handle.pid, command: 'node', cwd: '/workspace' };
    await ask(realm, 'process.commit', { pid: await ask(realm, 'process.reserve', reserve) });
    expect(root.signal(handle.pid, 'SIGTERM')).toBe('ok');
    expect(realm.terminated).toBe(0);
    // Told of its child's end, a wrapper exits with it.
    sealWorkerOutput(realm.spec.outputState);
    realm.spec.stdio.ipc.postMessage({ kind: 'control:self-exit', code: 7 });
    realm.post({ host: null });
    expect(realm.terminated).toBe(1);
    expect(await closed).toEqual([null, 'SIGTERM']);
  });

  it("a signal it took stays its end, though it fails with its own child's end meanwhile", async () => {
    const { handle, realm } = spawn();
    let text = '';
    handle.stderr().on('data', (chunk) => {
      text += new TextDecoder().decode(chunk as Uint8Array);
    });
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    const reserve = { ppid: handle.pid, command: 'node', cwd: '/workspace' };
    await ask(realm, 'process.commit', { pid: await ask(realm, 'process.reserve', reserve) });
    expect(root.signal(handle.pid, 'SIGTERM')).toBe('ok');
    announceWorkerReport(realm.spec.outputState);
    fail(realm, 'from an exit listener');
    expect(realm.terminated).toBe(1);
    expect(await closed).toEqual([null, 'SIGTERM']);
    expect(text).toBe('');
  });

  it("the terminal's signal: dead where it runs, with its threads, its Worker kept for a child that caught it", async () => {
    const { handle, realm } = spawn();
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    guest.spawnWorkerThread(spec, { pid: program.pid, ppid: 1 });
    const thread = workers.at(-1) as HostRealmWorker;
    const server = root.spawnWorker('node', spec, handle.pid);
    const serving = workers.at(-1) as HostRealmWorker;
    await ask(serving, 'process.caught-signals', { mask: signalBit('SIGINT') });
    const told = [realm, thread].map((of) => {
      const frames: unknown[] = [];
      (of.spec.hostControl as MessagePort).onmessage = ({ data }) => frames.push(data);
      return frames;
    });

    expect(program.signalTree('SIGINT')).toBe(true);
    // In the middle of a computation it reads the word; waiting for its loop, it gets the frame.
    expect([realm, thread].map((of) => signalledBy(of.spec.outputState))).toEqual([
      'SIGINT',
      'SIGINT',
    ]);
    const dying = { kind: 'control:signal', signal: 'SIGINT', dying: true };
    await vi.waitFor(() =>
      expect(told).toEqual([[{ ...dying, pid: handle.pid }], [{ ...dying, pid: program.pid }]]),
    );
    // A supervisor's own `child.kill()` after the key.
    expect(root.signal(handle.pid, 'SIGTERM')).toBe('ok');
    expect([realm, thread, serving].map(({ terminated }) => terminated)).toEqual([0, 0, 0]);

    server.kill('SIGKILL');
    expect(await closed).toEqual([null, 'SIGINT']);
    expect(realm.terminated).toBe(1);
    await vi.waitFor(() => expect(program.signalCode).toBe('SIGINT'));
  });

  it('a signal that ends it leaves it in the call it waits in, its own child still ending', async () => {
    const { handle, realm } = spawn();
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    const reserve = { ppid: handle.pid, command: 'node', cwd: '/workspace' };
    await ask(realm, 'process.commit', { pid: await ask(realm, 'process.reserve', reserve) });
    // `execSync('kill -HUP ' + process.pid)`: the command answers after the signal.
    let answer: (() => void) | undefined;
    getKernelDispatcher().register(
      'test.command',
      () =>
        new Promise<null>((resolve) => {
          answer = () => resolve(null);
        }),
    );
    let resumed = false;
    void ask(realm, 'test.command', null).then(
      () => {
        resumed = true;
      },
      () => {},
    );
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(root.signal(handle.pid, 'SIGHUP')).toBe('ok');
    expect(realm.terminated).toBe(0);
    answer?.();
    expect(await closed).toEqual([null, 'SIGHUP']);
    expect(realm.terminated).toBe(1);
    expect(resumed).toBe(false);
  });

  it('its signal is noted before anything it started is ended', () => {
    const { handle, realm } = spawn();
    root.spawnWorker('node', spec, handle.pid);
    const started = workers.at(-1) as HostRealmWorker;
    let noted: unknown;
    started.terminate = () => {
      noted = signalledBy(realm.spec.outputState);
    };
    expect(root.signal(handle.pid, 'SIGKILL')).toBe('ok');
    expect(noted).toBe('SIGKILL');
  });

  it('its end waits for the report of its uncaught error, its host late or not', async () => {
    const { handle, realm } = spawn();
    let text = '';
    handle.stderr().on('data', (chunk) => {
      text += new TextDecoder().decode(chunk as Uint8Array);
    });
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    const next = new Promise((resolve) => handle.once('message', resolve));
    announceWorkerReport(realm.spec.outputState);
    sealWorkerOutput(realm.spec.outputState);
    realm.spec.stdio.ipc.postMessage({ kind: 'control:self-exit', code: 3 });
    // Its parent has taken the exit once it takes what follows on that port; the host is busy yet.
    realm.spec.stdio.ipc.postMessage({ kind: 'ipc:message', payload: 'after the exit' });
    expect(await Promise.race([next, closed])).toBe('after the exit');
    fail(realm, 'boom');
    expect(await closed).toEqual([3, null]);
    expect(text).toBe('Uncaught Error: boom\n');
  });

  it('a kill that forestalls the report of an uncaught error leaves nothing to wait for', async () => {
    const { handle, realm } = spawn();
    const closed = new Promise((resolve) => handle.once('close', (...outcome) => resolve(outcome)));
    announceWorkerReport(realm.spec.outputState);
    expect(handle.kill('SIGKILL')).toBe(true);
    expect(await closed).toEqual([null, 'SIGKILL']);
  });

  it('a signal after its own end, its parent not reached yet, changes nothing', async () => {
    const { handle, realm } = spawn();
    const exited = new Promise((resolve) => handle.once('exit', (...outcome) => resolve(outcome)));
    sealWorkerOutput(realm.spec.outputState);
    realm.spec.stdio.ipc.postMessage({ kind: 'control:self-exit', code: 3 });
    realm.post({ host: null });
    expect(handle.signal('SIGTERM')).toBe(true);
    expect(await exited).toEqual([3, null]);
  });

  it("its parent's end ends it", async () => {
    const { handle, realm } = spawn();
    program.kill('SIGKILL');
    expect(realm.terminated).toBe(1);
    await vi.waitFor(() => expect(root.signal(handle.pid, null)).toBe('ESRCH'));
  });

  it('is refused, and leaves no pid, when its parent ends before the request comes', async () => {
    const own = readKernelProcessSpec() as KernelProcessSpec;
    publishKernelProcessSpec({
      ...own,
      hostWorker: (request) => {
        program.kill('SIGKILL');
        own.hostWorker?.(request);
      },
    });
    expect(() => spawn()).toThrow();
    expect(workers).toHaveLength(1);
    await vi.waitFor(() =>
      expect(root.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]),
    );
  });

  it('reads what its parent wrote before it blocked, as much as the pipe takes, then its end', async () => {
    const { handle, realm } = spawn({ stdinMode: 'pull' });
    const stdin = handle.stdin();
    const read = (length: number) => ask(realm, 'kernel.stdin', { op: 'read', length, wait: true });
    let written = 0;
    const wrote = (): void => {
      written += 1;
    };
    stdin.write(new Uint8Array(65_536).fill(1), wrote);
    stdin.write(new Uint8Array(65_536).fill(1), wrote);
    // No task: its parent may block now.
    for (let i = 0; i < 9; i += 1) await null;
    expect(written).toBe(2);
    // What finds the pipe full waits for a read.
    stdin.write(new Uint8Array(65_537).fill(1), wrote);
    stdin.end();
    let got = 0;
    for (;;) {
      const bytes = (await read(65_536)) as Uint8Array | null;
      if (!bytes?.length) break;
      got += bytes.length;
    }
    expect(got).toBe(196_609);
    expect(written).toBe(3);
  });

  it('reads any number of small writes that waited for it', async () => {
    const child = {};
    const pipe = hostInput(
      new SyncRpcDispatcher(),
      child,
      () => {},
      () => {},
    );
    pipe.accept({ type: 'write', bytes: new Uint8Array(65_537) });
    for (let i = 0; i < 10_000; i += 1)
      pipe.accept({ type: 'write', bytes: Uint8Array.of(i % 251) });
    pipe.accept({ type: 'end' });
    const stdin = borrowWorkerInput(child);
    const got: number[] = [];
    for (;;) {
      const bytes = await stdin?.read();
      if (!bytes) break;
      got.push(...bytes);
    }
    expect(got).toHaveLength(75_537);
    expect(got.findIndex((byte, i) => byte !== (i < 65_537 ? 0 : (i - 65_537) % 251))).toBe(-1);
    pipe.dispose();
  });

  it('its fd 0 ends in a later turn of its parent, at once when that destroys it', async () => {
    const { handle, realm } = spawn({ stdinMode: 'pull' });
    const other = spawn({ stdinMode: 'pull' });
    const end = (of: HostRealmWorker): Promise<unknown> =>
      ask(of, 'kernel.stdin', { op: 'read', length: 1, wait: true });
    const told: string[] = [];
    const stdin = handle.stdin();
    stdin.once('finish', () => told.push('finish'));
    stdin.end();
    other.handle.stdin().destroy();
    for (let i = 0; i < 9; i += 1) await null;
    expect(told).toEqual([]);
    expect(await end(realm)).toHaveLength(0);
    expect(await end(other.realm)).toHaveLength(0);
    expect(told).toEqual(['finish']);
  });

  it('a write its parent cuts short by destroying fd 0 fails, before its close; the child reads what got in', async () => {
    const { handle, realm } = spawn({ stdinMode: 'pull' });
    const stdin = handle.stdin();
    const told: unknown[] = [];
    const tell = (error?: Error | null): void => void told.push((error as { code?: string })?.code);
    stdin.once('error', () => told.push('error'));
    stdin.once('close', () => told.push('close'));
    stdin.write(new Uint8Array(200_000).fill(1), tell);
    stdin.write('x', tell);
    stdin.destroy();
    expect(told).toEqual([]);
    let got = 0;
    for (;;) {
      const read = { op: 'read', length: 65_536, wait: true };
      const bytes = (await ask(realm, 'kernel.stdin', read)) as Uint8Array;
      if (!bytes.length) break;
      got += bytes.length;
    }
    expect(got).toBe(131_072);
    expect(told).toEqual(['ECANCELED', 'ECANCELED', 'close']);
  });

  it('a parent writing to a child that closed its fd 0 gets EPIPE', async () => {
    const { handle, realm } = spawn({ stdinMode: 'pull' });
    const failed = new Promise((resolve) => handle.stdin().once('error', resolve));
    // More than the pipe and what may be on its way there: it waits, and there is no reader now.
    handle.stdin().write(new Uint8Array(200_000));
    await ask(realm, 'kernel.stdin', { op: 'close' });
    expect(await failed).toMatchObject({ code: 'EPIPE' });
  });

  it('takes from a terminal behind its fd 0 only what it reads, and leaves the rest', async () => {
    const { handle, realm } = spawn({ stdinMode: 'pull' });
    const asked: (number | undefined)[] = [];
    const release = handle.attachStdin(
      {
        read: async (_signal, length) => {
          asked.push(length);
          return Uint8Array.of(7);
        },
      },
      () => {},
    );
    expect(await ask(realm, 'kernel.stdin', { op: 'read', length: 1, wait: true })).toEqual(
      Uint8Array.of(7),
    );
    expect(asked).toHaveLength(1);
    release();
  });

  describe('a thread of it', () => {
    let child: WorkerProcessHandle;
    let realm: HostRealmWorker;
    let text: string;
    const startThread = (id: number): void => {
      const init = { type: 'init', spec: { ...realm.spec, syncRing: createSabRing().sab } };
      realm.post({ host: { id, init, transfer: [], events: new MessageChannel().port1 } });
    };
    /** The host serves the request now; what it tells the parent comes with a later task. */
    const request = (from: HostRealmWorker, frame: Uint8Array): SabRing => {
      const ring = SabRing.attach(from.spec.syncRing, from.spec.payloadCapacity);
      ring.writeRequest(frame);
      getKernelDispatcher().pumpAttached();
      return ring;
    };
    const print = (): SabRing =>
      request(
        workers.at(-1) as HostRealmWorker,
        encodeBinaryRequest('kernel.process-output', Uint8Array.of(1, 0x68, 0x69)),
      );

    beforeEach(() => {
      const spawned = spawn();
      child = spawned.handle;
      realm = spawned.realm;
      text = '';
      child.stdout().on('data', (chunk) => {
        text += new TextDecoder().decode(chunk as Uint8Array);
      });
      startThread(1);
      expect(workers.at(-1)?.spec.pid).toBe(child.pid);
    });

    it('goes on after its write, its parent reading or not', async () => {
      const ring = print();
      // No task: the parent has not had its turn.
      for (let i = 0; i < 9; i += 1) await null;
      expect(decodeReply(ring.waitReply(0))).toMatchObject({ ok: true });
      expect(text).toBe('');
      await vi.waitFor(() => expect(text).toBe('hi'));
    });

    it('a kill of the child loses no line written before it, terminated or killed with it', async () => {
      print();
      const reply = request(realm, encodeRequest({ method: 'hosted-worker.end', payload: 1 }));
      expect(decodeReply(reply.waitReply(0))).toMatchObject({ ok: true });
      startThread(2);
      print();
      expect(child.signal('SIGKILL')).toBe(true);
      await new Promise((resolve) => child.once('close', resolve));
      expect(text).toBe('hihi');
    });

    it("its parent's own SIGKILL waits for a line on its way", async () => {
      print();
      expect(child.kill('SIGKILL')).toBe(true);
      await new Promise((resolve) => child.once('close', resolve));
      expect(text).toBe('hi');
    });

    it('its write after the output of its process has ended gets no reply', async () => {
      sealWorkerOutput(realm.spec.outputState);
      const ring = print();
      for (let i = 0; i < 9; i += 1) await null;
      expect(() => ring.waitReply(0)).toThrow('timed out');
    });
  });
});
