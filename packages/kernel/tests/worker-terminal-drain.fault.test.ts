import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeIpcFrame } from '../src/process-control-frame.ts';
import {
  DESCENDANT_SETTLEMENT_DEADLINE_MS,
  ProcessManager,
  type WorkerProcessHandle,
} from '../src/process-manager.ts';
import {
  KERNEL_SYNC_CALL_KEY,
  markRealmExiting,
  publishKernelSyncApi,
} from '../src/shared-globals.ts';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  setKernelWorkerUrl,
  setWorkerFactoryForTests,
  spawnKernelWorker,
} from '../src/spawn-worker.ts';
import {
  type WorkerSpawnSpec,
  finalizeWorkerEntry,
  installWorkerPeerCloseAttestation,
} from '../src/worker-entry.ts';
import * as workerStdioDrain from '../src/worker-stdio-drain.ts';
import {
  bindWorkerStdioOutput,
  createWorkerOutputState,
  cutWorkerOutput,
  sealWorkerControl,
  sealWorkerOutput,
  watchWorkerControlClose,
  workerOutputAttestation,
} from '../src/worker-stdio-drain.ts';
import { attestedExit } from './attested-exit.ts';

const MAX_CHUNKS = 0x7fffffff;
const TOTAL_CHUNK_CEILING = MAX_CHUNKS * 2;
type WorkerListener = (event: MessageEvent) => void;
type WorkerOutputName = 'stdout' | 'stderr';

interface DesiredWorkerOutputTargets {
  readonly stdout: number;
  readonly stderr: number;
  readonly controlSealed?: boolean;
}

interface DesiredWorkerOutputReceiver {
  acceptOrderFrame(frame: unknown): void;
  acceptControlSeal(frame: unknown): void;
  cut(targets: DesiredWorkerOutputTargets): void;
  abandon(): void;
}

interface DesiredWorkerOutputReceiverEvents {
  onChunk(stream: WorkerOutputName, bytes: Uint8Array): void;
  onDrained(): void;
  onProtocolError(error: Error): void;
}

interface TrustedOrderFrame {
  readonly kind: 'control:stdio-order';
  readonly stream: WorkerOutputName;
  readonly order: number;
  readonly attestation: string;
}

type BindWorkerStdioOutputReceiver = (
  ports: Readonly<{ stdout: MessagePort; stderr: MessagePort }>,
  state: ReturnType<typeof createWorkerOutputState>,
  events: DesiredWorkerOutputReceiverEvents,
) => DesiredWorkerOutputReceiver;

function bindDesiredWorkerOutputReceiver(
  ports: Readonly<{ stdout: MessagePort; stderr: MessagePort }>,
  state: ReturnType<typeof createWorkerOutputState>,
  events: DesiredWorkerOutputReceiverEvents,
): DesiredWorkerOutputReceiver {
  const bind = (
    workerStdioDrain as unknown as {
      readonly bindWorkerStdioOutputReceiver?: BindWorkerStdioOutputReceiver;
    }
  ).bindWorkerStdioOutputReceiver;
  if (typeof bind !== 'function') {
    throw new Error('ADR-0340 RED: bindWorkerStdioOutputReceiver is not implemented');
  }
  return bind(ports, state, events);
}

type DesiredBindWorkerStdioOutput = (
  outputPort: MessagePort,
  state: ReturnType<typeof createWorkerOutputState>,
  stream: WorkerOutputName,
  controlPort: MessagePort,
) => ReturnType<typeof bindWorkerStdioOutput>;

function bindDesiredWorkerStdioOutput(
  outputPort: MessagePort,
  state: ReturnType<typeof createWorkerOutputState>,
  stream: WorkerOutputName,
  controlPort: MessagePort,
): ReturnType<typeof bindWorkerStdioOutput> {
  return (bindWorkerStdioOutput as unknown as DesiredBindWorkerStdioOutput)(
    outputPort,
    state,
    stream,
    controlPort,
  );
}

interface OrderedReceiverSubject {
  readonly state: ReturnType<typeof createWorkerOutputState>;
  readonly stdout: MessageChannel;
  readonly stderr: MessageChannel;
  readonly chunks: string[];
  readonly errors: Error[];
  readonly receiver: DesiredWorkerOutputReceiver;
  readonly drained: { count: number };
}

function orderedReceiverSubject(state = createWorkerOutputState()): OrderedReceiverSubject {
  const stdout = new MessageChannel();
  const stderr = new MessageChannel();
  const chunks: string[] = [];
  const errors: Error[] = [];
  const drained = { count: 0 };
  const receiver = bindDesiredWorkerOutputReceiver(
    { stdout: stdout.port1, stderr: stderr.port1 },
    state,
    {
      onChunk: (stream, bytes) => chunks.push(`${stream}:${new TextDecoder().decode(bytes)}`),
      onDrained: () => drained.count++,
      onProtocolError: (error) => errors.push(error),
    },
  );
  return { state, stdout, stderr, chunks, errors, receiver, drained };
}

function trustedOrderFrame(
  state: ReturnType<typeof createWorkerOutputState>,
  stream: WorkerOutputName,
  order: number,
): TrustedOrderFrame {
  return {
    kind: 'control:stdio-order',
    stream,
    order,
    attestation: workerOutputAttestation(state),
  };
}

function cutWithUnknownTargets(receiver: DesiredWorkerOutputReceiver, targets: unknown): void {
  (receiver.cut as unknown as (targets: unknown) => void)(targets);
}

async function deliverRawOutput(
  subject: OrderedReceiverSubject,
  stream: WorkerOutputName,
  frame: unknown,
): Promise<void> {
  const channel = subject[stream];
  const delivered = new Promise<void>((resolve) => {
    channel.port1.addEventListener('message', () => resolve(), { once: true });
  });
  channel.port2.postMessage(frame);
  await delivered;
}

function expectReceiverProtocolFailure(
  subject: OrderedReceiverSubject,
  expectedChunks: readonly string[] = [],
): void {
  expect(subject.chunks).toEqual(expectedChunks);
  expect(subject.drained.count).toBe(0);
  expect(subject.errors).toHaveLength(1);
  expect(subject.errors[0]).toBeInstanceOf(Error);
}

class BoundaryWorker implements WorkerLike {
  readonly posted: unknown[] = [];
  readonly terminate = vi.fn();
  readonly #listeners = new Map<string, Set<WorkerListener>>();

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  addEventListener(type: string, listener: WorkerListener): void {
    const listeners = this.#listeners.get(type) ?? new Set<WorkerListener>();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: WorkerListener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  fire(type: string, data: unknown): void {
    const event = new MessageEvent(type, { data });
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }

  fireError(message: string): void {
    const event = Object.assign(new MessageEvent('error'), { message });
    for (const listener of [...(this.#listeners.get('error') ?? [])]) listener(event);
  }
}

interface CapturedInit {
  readonly spec: WorkerSpawnSpec;
}

interface Subject {
  readonly manager: ProcessManager;
  readonly handle: WorkerProcessHandle;
  readonly worker: BoundaryWorker;
  readonly init: CapturedInit;
}

function spawnSubject(
  worker: BoundaryWorker,
  serve = true,
  manager = new ProcessManager(),
  ppid = 1,
): Subject {
  setWorkerFactoryForTests(() => worker);
  const handle = manager.spawnWorker(
    'terminal-drain-fault',
    {
      entry: {
        kind: 'source',
        code: 'void 0;',
        sourceUrl: '/terminal-drain-fault.js',
      },
      argv: ['terminal-drain-fault'],
      env: {},
      cwd: '/workspace',
      serve,
    },
    ppid,
  );
  if (handle.kind !== 'worker') throw new Error('expected Worker process handle');
  const init = worker.posted[0] as CapturedInit;
  return { manager, handle, worker, init };
}

function observeTerminal(handle: WorkerProcessHandle): {
  readonly closed: Promise<void>;
  readonly events: string[];
} {
  const events: string[] = [];
  handle.on('peererror', () => events.push('peererror'));
  handle.on('exit', (code, signal) => events.push(`exit:${String(code)}/${String(signal)}`));
  const closed = new Promise<void>((resolve) => {
    handle.on('close', (code, signal) => {
      events.push(`close:${String(code)}/${String(signal)}`);
      resolve();
    });
  });
  return { closed, events };
}

async function closesWithin(closed: Promise<void>, timeoutMs = 50): Promise<'closed' | 'timeout'> {
  return await Promise.race([
    closed.then(() => 'closed' as const),
    new Promise<'timeout'>((resolve) => {
      setTimeout(() => resolve('timeout'), timeoutMs);
    }),
  ]);
}

function decodeOutputChunk(chunk: unknown): string {
  if (!(chunk instanceof Uint8Array)) throw new TypeError('expected Uint8Array output');
  return new TextDecoder().decode(chunk);
}

describe('Worker terminal drain fault matrix', () => {
  beforeEach(() => {
    setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
  });

  afterEach(() => {
    clearWorkerFactoryForTests();
    clearKernelWorkerUrl();
    clearKernelDispatcher();
    vi.restoreAllMocks();
  });

  it('settles abrupt peer death once when its one process-wide active write is stranded', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    const words = new Int32Array(subject.init.spec.outputState);

    // Fault injection at the SAB boundary: the producer died after claiming
    // admission but before commit/finally. A dead peer can never clear this
    // process-wide active claim, so peererror must abandon it rather than wait.
    Atomics.store(words, 1, 1);
    subject.init.spec.stdio.ipc.postMessage({ kind: 'control:peer-closing' });

    const winner = await closesWithin(observed.closed);

    expect.soft(winner).toBe('closed');
    expect(observed.events).toEqual(['peererror', 'close:null/null']);
    expect(subject.handle.exitCode).toBeNull();
    expect(subject.handle.signalCode).toBeNull();
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
    expect(subject.worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('reports corrupt output control while abrupt worker death still settles', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const events: string[] = [];
    subject.handle.stderr().on('data', (chunk: unknown) => {
      events.push(`stderr:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.on('exit', (code, signal) => {
      events.push(`exit:${String(code)}/${String(signal)}`);
    });
    const closed = new Promise<void>((resolve) => {
      subject.handle.on('close', (code, signal) => {
        events.push(`close:${String(code)}/${String(signal)}`);
        resolve();
      });
    });
    const words = new Int32Array(subject.init.spec.outputState);
    Atomics.store(words, 0, 41);
    Atomics.store(words, 1, 7);

    subject.worker.fireError('worker died with corrupt output state');
    await closed;

    expect(events).toEqual([
      'stderr:worker died with corrupt output state\n' +
        'Worker output state has invalid phase 41 and active value 7\n',
      'exit:1/null',
      'close:1/null',
    ]);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  it('turns corrupt output control on private peer-close into a finite loud failure', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const events: string[] = [];
    subject.handle.stderr().on('data', (chunk: unknown) => {
      events.push(`stderr:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.on('exit', (code, signal) => {
      events.push(`exit:${String(code)}/${String(signal)}`);
    });
    const closed = new Promise<void>((resolve) => {
      subject.handle.on('close', (code, signal) => {
        events.push(`close:${String(code)}/${String(signal)}`);
        resolve();
      });
    });
    const words = new Int32Array(subject.init.spec.outputState);
    Atomics.store(words, 0, 41);
    Atomics.store(words, 1, 7);

    subject.init.spec.stdio.ipc.postMessage({ kind: 'control:peer-closing' });
    expect(await closesWithin(closed)).toBe('closed');

    expect(events).toEqual([
      'stderr:Worker output state has invalid phase 41 and active value 7\n',
      'exit:1/null',
      'close:1/null',
    ]);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  // Premise changed (#763 review, ADR-0340 Correction 2026-12-10): this row read a global error after
  // an accepted signal as the writer's death and abandoned. A global error is a report from a running
  // realm: the cut keeps waiting on the stranded write, a SIGKILL ends it, the signal stands.
  it('keeps an accepted signal across a global error; a SIGKILL ends the cut a dead writer strands', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    const words = new Int32Array(subject.init.spec.outputState);
    Atomics.store(words, 1, 1);

    expect(subject.handle.kill('SIGTERM')).toBe(true);
    subject.worker.fire(
      'error',
      Object.assign(new MessageEvent('error'), { message: 'worker died during output' }),
    );
    expect(Atomics.load(words, 1)).toBe(1);
    expect(subject.worker.terminate).not.toHaveBeenCalled();

    expect(subject.handle.kill('SIGKILL')).toBe(true);
    await observed.closed;
    expect(observed.events).toEqual(['exit:null/SIGTERM', 'close:null/SIGTERM']);
    expect(subject.handle.signalCode).toBe('SIGTERM');
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
    expect(subject.worker.terminate).toHaveBeenCalled();
  });

  it('SIGKILL physically terminates without waiting for a stranded output write', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    const words = new Int32Array(subject.init.spec.outputState);
    Atomics.store(words, 1, 1);

    expect(subject.handle.kill('SIGKILL')).toBe(true);
    const physicalTerminationsBeforePeerDeath = subject.worker.terminate.mock.calls.length;
    const settlementBeforePeerDeath = await closesWithin(observed.closed);

    if (settlementBeforePeerDeath === 'timeout') {
      subject.worker.fireError('worker remained alive after SIGKILL');
      await observed.closed;
    }

    expect(physicalTerminationsBeforePeerDeath).toBe(1);
    expect(settlementBeforePeerDeath).toBe('closed');
    expect(observed.events).toEqual(['exit:null/SIGKILL', 'close:null/SIGKILL']);
    expect(subject.handle.signalCode).toBe('SIGKILL');
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  // `Worker#terminate()` stops, then listens for 'exit' (Node's order; PR #759): a terminal
  // emitted inside `kill()` would never settle it. Every path a Worker handle's kill takes.
  it.each([
    ['a live worker', (_subject: Subject) => {}],
    ['a second kill', (subject: Subject) => subject.handle.kill('SIGKILL')],
    [
      'an accepted natural exit',
      (subject: Subject) => {
        sealWorkerOutput(subject.init.spec.outputState);
        subject.worker.fire('message', attestedExit(subject.worker, 5) as unknown as MessageEvent);
      },
    ],
  ] as const)(
    'a SIGKILL of %s runs no terminal listener before kill() returns',
    async (_, before) => {
      const subject = spawnSubject(new BoundaryWorker());
      const observed = observeTerminal(subject.handle);
      before(subject);
      const seen = [...observed.events];

      subject.handle.kill('SIGKILL');

      expect(observed.events).toEqual(seen);
      await observed.closed;
      expect(observed.events.filter((event) => event.startsWith('exit:'))).toHaveLength(1);
      const events = [...observed.events];
      expect(subject.handle.kill('SIGKILL')).toBe(false); // ended: no listener runs in it either
      expect(observed.events).toEqual(events);
    },
  );

  // Premise changed (#763 review, ADR-0340 Correction 2026-12-10): the global error used to abandon
  // here and release the waiter. It keeps waiting now; the SIGKILL releases it.
  it('keeps the output waiter of an accepted signal across a global error; a SIGKILL releases it', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    const words = new Int32Array(subject.init.spec.outputState);
    const atomics = Atomics as unknown as {
      waitAsync(
        words: Int32Array,
        index: number,
        value: number,
      ): {
        readonly async: boolean;
        readonly value: Promise<'ok' | 'timed-out'> | 'not-equal';
      };
    };
    const nativeWaitAsync = atomics.waitAsync.bind(Atomics);
    let pendingWaiters = 0;
    let allWaitersReleased: (() => void) | undefined;
    const waitersReleased = new Promise<void>((resolve) => {
      allWaitersReleased = resolve;
    });
    vi.spyOn(atomics, 'waitAsync').mockImplementation((words, index, value) => {
      const waiting = nativeWaitAsync(words, index, value);
      if (!waiting.async) return waiting;
      pendingWaiters++;
      return {
        async: true,
        value: (waiting.value as Promise<'ok' | 'timed-out'>).finally(() => {
          pendingWaiters--;
          if (pendingWaiters === 0) allWaitersReleased?.();
        }),
      };
    });

    Atomics.store(words, 1, 1);

    expect(subject.handle.kill('SIGTERM')).toBe(true);
    expect(pendingWaiters).toBe(1);
    subject.worker.fireError('worker died during admitted output');
    expect(Atomics.load(words, 1)).toBe(1);

    expect(subject.handle.kill('SIGKILL')).toBe(true);
    await observed.closed;
    await waitersReleased;

    expect(pendingWaiters).toBe(0);
    expect(Atomics.load(words, 1)).toBe(0);
    expect(observed.events).toEqual(['exit:null/SIGTERM', 'close:null/SIGTERM']);
  });

  it('settles an accepted signal when synchronous output-state validation fails', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    const words = new Int32Array(subject.init.spec.outputState);
    Atomics.store(words, 0, 99);

    expect(() => subject.handle.kill('SIGTERM')).not.toThrow();
    expect(await closesWithin(observed.closed)).toBe('closed');
    expect(observed.events).toEqual(['exit:null/SIGTERM', 'close:null/SIGTERM']);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  it('delivers a zero-child-output global-error diagnostic before terminal events', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const events: string[] = [];
    subject.handle.stderr().on('data', (chunk: unknown) => {
      events.push(`stderr:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.on('exit', (code, signal) => {
      events.push(`exit:${String(code)}/${String(signal)}`);
    });
    const closed = new Promise<void>((resolve) => {
      subject.handle.on('close', (code, signal) => {
        events.push(`close:${String(code)}/${String(signal)}`);
        resolve();
      });
    });

    sealWorkerOutput(subject.init.spec.outputState);
    subject.worker.fireError('zero-output-global-error');
    await closed;
    await Promise.resolve();

    expect(events).toEqual(['stderr:zero-output-global-error\n', 'exit:1/null', 'close:1/null']);
  });

  it('keeps prior child stderr before the synthesized global-error diagnostic', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const events: string[] = [];
    subject.handle.stderr().on('data', (chunk: unknown) => {
      events.push(`stderr:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.on('exit', (code, signal) => {
      events.push(`exit:${String(code)}/${String(signal)}`);
    });
    const closed = new Promise<void>((resolve) => {
      subject.handle.on('close', (code, signal) => {
        events.push(`close:${String(code)}/${String(signal)}`);
        resolve();
      });
    });

    bindDesiredWorkerStdioOutput(
      subject.init.spec.stdio.stderr,
      subject.init.spec.outputState,
      'stderr',
      subject.init.spec.stdio.ipc,
    ).write(new TextEncoder().encode('prior-child-stderr\n'));
    sealWorkerOutput(subject.init.spec.outputState);
    subject.worker.fireError('later-global-error');
    await closed;

    expect(events).toEqual([
      'stderr:prior-child-stderr\n',
      'stderr:later-global-error\n',
      'exit:1/null',
      'close:1/null',
    ]);
  });

  // #649: the Worker's exit message and the control port race; the boundary fires the exit at once,
  // before the port delivers a frame (no timer). Node: a thread's messages and its 'error' come
  // before 'exit'.
  it('delivers control frames the child posted before its exit message, which arrives first', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);
    subject.handle.on('message', (message) => observed.events.push(`message:${String(message)}`));
    subject.handle.on('ipc:error', (wire) => observed.events.push(`ipc:error:${String(wire)}`));
    const ipc = subject.init.spec.stdio.ipc;
    ipc.postMessage({ kind: 'ipc:message', payload: 'before-exit' });
    ipc.postMessage({ kind: 'ipc:error', payload: 'error-before-exit' });

    finalizeWorkerEntry(
      { postMessage: (message) => subject.worker.fire('message', message), close() {} },
      subject.init.spec,
      { threw: false, code: 0 },
    );
    await observed.closed;

    expect(observed.events).toEqual([
      'message:before-exit',
      'ipc:error:error-before-exit',
      'exit:0/null',
      'close:0/null',
    ]);
  });

  // Node: an uncloneable postMessage throws DataCloneError to its caller and the channel lives on.
  // Before, the parent closed its control port here: later messages were lost, and the order
  // witness of output the child wrote afterwards never arrived, so the child never exited.
  it('throws an uncloneable send to its caller; later messages, output and the exit still arrive', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);
    subject.handle
      .stdout()
      .on('data', (chunk: unknown) => observed.events.push(`stdout:${decodeOutputChunk(chunk)}`));
    const childIpc = subject.init.spec.stdio.ipc;
    const childGot = new Promise<unknown>((resolve) => {
      childIpc.addEventListener('message', (event) => resolve(event.data), { once: true });
    });
    childIpc.start();

    let thrown: unknown;
    try {
      subject.handle.send({ f() {} });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as { name?: unknown } | undefined)?.name).toBe('DataCloneError');
    expect(subject.handle.send('after')).toBe(true);
    expect(await childGot).toEqual({ kind: 'ipc:message', payload: 'after' });

    bindWorkerStdioOutput(
      subject.init.spec.stdio.stdout,
      subject.init.spec.outputState,
      'stdout',
      childIpc,
    ).write(new TextEncoder().encode('out-after'));
    finalizeWorkerEntry(
      { postMessage: (message) => subject.worker.fire('message', message), close() {} },
      subject.init.spec,
      { threw: false, code: 0 },
    );

    await observed.closed;
    expect(observed.events).toEqual(['stdout:out-after', 'exit:0/null', 'close:0/null']);
  });

  // A global error reaches the parent before the child's seal (its microtask after the error
  // event): output it committed before the error is still delivered, then the diagnostic.
  function outputEvents(subject: Subject): {
    readonly events: string[];
    readonly closed: Promise<void>;
  } {
    const observed = observeTerminal(subject.handle);
    subject.handle.stdout().on('data', (chunk: unknown) => {
      observed.events.push(`stdout:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.stderr().on('data', (chunk: unknown) => {
      observed.events.push(`stderr:${decodeOutputChunk(chunk)}`);
    });
    return observed;
  }

  function writeChild(subject: Subject, stream: WorkerOutputName, text: string): void {
    bindDesiredWorkerStdioOutput(
      subject.init.spec.stdio[stream],
      subject.init.spec.outputState,
      stream,
      subject.init.spec.stdio.ipc,
    ).write(new TextEncoder().encode(text));
  }

  it('delivers output committed before an unsealed global error, then its diagnostic', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = outputEvents(subject);
    writeChild(subject, 'stdout', 'exit listener 1\n');
    writeChild(subject, 'stderr', 'exit listener err 1\n');
    subject.worker.fireError('Uncaught Error: timer');

    await observed.closed;
    expect(observed.events).toEqual([
      'stdout:exit listener 1\n',
      'stderr:exit listener err 1\n',
      'stderr:Uncaught Error: timer\n',
      'exit:1/null',
      'close:1/null',
    ]);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  /** Once the parent's stream emitted `text`: an event, not a turn. */
  function delivered(subject: Subject, stream: WorkerOutputName, text: string): Promise<void> {
    const readable = stream === 'stdout' ? subject.handle.stdout() : subject.handle.stderr();
    return new Promise((resolve) => {
      const onData = (chunk: unknown): void => {
        if (decodeOutputChunk(chunk) !== text) return;
        readable.off('data', onData);
        resolve();
      };
      readable.on('data', onData);
    });
  }

  /** The child's `control:self-exit`, once the parent handled it (its `onmessage` runs first). */
  async function selfExit(subject: Subject, code: number): Promise<void> {
    const port = subject.handle.ports.ipc;
    const handled = new Promise<void>((resolve) => {
      const onMessage = (event: MessageEvent): void => {
        if ((event.data as { readonly kind?: unknown }).kind !== 'control:self-exit') return;
        port.removeEventListener('message', onMessage);
        resolve();
      };
      port.addEventListener('message', onMessage);
    });
    subject.init.spec.stdio.ipc.postMessage({ kind: 'control:self-exit', code });
    await handled;
  }

  // A report does not release an admitted writer. An actual stop does, via either kill route.
  const strandingEnds = {
    'an unsealed global error': {
      end: async (subject: Subject) => subject.worker.fireError('Uncaught Error: died mid-write'),
      tail: ['stderr:Uncaught Error: died mid-write\n', 'exit:1/null', 'close:1/null'],
    },
    'a self-exit': {
      end: (subject: Subject) => selfExit(subject, 3),
      tail: ['exit:3/null', 'close:3/null'],
    },
  } as const;
  const sigkills = {
    'its handle': (subject: Subject) => subject.handle.kill('SIGKILL'),
    'the process table': (subject: Subject) => subject.manager.kill(subject.handle.pid, 'SIGKILL'),
  } as const;
  for (const [endName, { end, tail }] of Object.entries(strandingEnds)) {
    for (const [killName, kill] of Object.entries(sigkills)) {
      it(`a SIGKILL through ${killName} ends the cut of ${endName} a dead writer strands; delivered output stays`, async () => {
        const subject = spawnSubject(new BoundaryWorker());
        const observed = outputEvents(subject);
        const committed = delivered(subject, 'stdout', 'committed\n');
        writeChild(subject, 'stdout', 'committed\n');
        await committed;
        Atomics.store(new Int32Array(subject.init.spec.outputState), 1, 1);
        await end(subject);
        expect(observed.events).toEqual(['stdout:committed\n']);

        expect(kill(subject)).toBe(true);
        expect(subject.worker.terminate).toHaveBeenCalledTimes(1);
        await observed.closed;
        expect(observed.events).toEqual(['stdout:committed\n', ...tail]);
      });
    }
  }

  it('the installed close wrapper seals before reporting, retaining a delayed chunk', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = outputEvents(subject);
    const release = await writeChildInFlight(subject, 'stdout', 'A');
    const target = { postMessage: vi.fn(), close: vi.fn() };
    installWorkerPeerCloseAttestation(target, subject.init.spec);
    target.close();
    expect(workerStdioDrain.isWorkerOutputChildSealed(subject.init.spec.outputState)).toBe(true);
    release();
    await observed.closed;
    expect(observed.events).toEqual(['stdout:A', 'peererror', 'close:null/null']);
  });

  // Injected wire only: a dead writer cannot run the close hook, and the hook sends no frame
  // after PARENT_CUT. The real wrapper is exercised separately below.
  it('realm close retains committed in-flight output', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = outputEvents(subject);
    const release = await writeChildInFlight(subject, 'stdout', 'committed\n');
    Atomics.store(new Int32Array(subject.init.spec.outputState), 1, 1);
    subject.worker.fireError('Uncaught Error: dead writer');

    const handled = new Promise<void>((resolve) => {
      const port = subject.handle.ports.ipc;
      const listener = (event: MessageEvent) => {
        if (event.data.kind !== 'control:peer-closing') return;
        port.removeEventListener('message', listener);
        resolve();
      };
      port.addEventListener('message', listener);
    });
    subject.init.spec.stdio.ipc.postMessage({ kind: 'control:peer-closing' });
    await handled;
    release();

    await observed.closed;
    expect(observed.events).toEqual([
      'stdout:committed\n',
      'stderr:Uncaught Error: dead writer\n',
      'exit:1/null',
      'close:1/null',
    ]);
  });

  // Finding (#763 review): a global error after an accepted end (a natural or explicit exit, a
  // SIGTERM) still abandoned the cut, dropping output committed but in flight. The test holds the
  // bytes in flight on a relay until the error was seen. The accepted status stands.
  async function writeChildInFlight(
    subject: Subject,
    stream: WorkerOutputName,
    text: string,
  ): Promise<() => void> {
    const relay = new MessageChannel();
    const held = new Promise<unknown>((resolve) => {
      relay.port1.onmessage = (event) => resolve(event.data);
    });
    bindDesiredWorkerStdioOutput(
      relay.port2,
      subject.init.spec.outputState,
      stream,
      subject.init.spec.stdio.ipc,
    ).write(new TextEncoder().encode(text));
    const bytes = await held;
    relay.port1.close();
    return () => subject.init.spec.stdio[stream].postMessage(bytes);
  }
  const acceptedEnds = {
    'a self-exit': { end: (subject: Subject) => selfExit(subject, 3), status: '3/null' },
    // An explicit exit seals right after its request; the parent's cut may land first.
    'an explicit exit whose seal lands after the cut': {
      end: async (subject: Subject) => {
        await selfExit(subject, 3);
        expect(sealWorkerOutput(subject.init.spec.outputState)).toBe(false);
      },
      status: '3/null',
    },
    'a SIGTERM': {
      end: async (subject: Subject) => expect(subject.handle.kill('SIGTERM')).toBe(true),
      status: 'null/SIGTERM',
    },
  } as const;
  for (const [endName, { end, status }] of Object.entries(acceptedEnds)) {
    it(`delivers output in flight when an unsealed global error follows ${endName}`, async () => {
      const subject = spawnSubject(new BoundaryWorker());
      const observed = outputEvents(subject);
      const release = await writeChildInFlight(subject, 'stdout', 'committed\n');
      await end(subject);
      subject.worker.fireError('Uncaught Error: late');
      release();

      await observed.closed;
      expect(observed.events).toEqual([
        'stdout:committed\n',
        'stderr:Uncaught Error: late\n',
        `exit:${status}`,
        `close:${status}`,
      ]);
    });

    // Finding (#763 review, F1): a SIGKILL after the accepted end abandoned the cut, so output
    // committed but in flight was dropped (`main` refused that SIGKILL and delivered it).
    it(`keeps delivering output in flight when a SIGKILL follows ${endName}`, async () => {
      const subject = spawnSubject(new BoundaryWorker());
      const observed = outputEvents(subject);
      const release = await writeChildInFlight(subject, 'stdout', 'committed\n');
      await end(subject);
      expect(subject.handle.kill('SIGKILL')).toBe(true);
      release();

      await observed.closed;
      expect(observed.events).toEqual(['stdout:committed\n', `exit:${status}`, `close:${status}`]);
    });
  }

  for (const [endName, { end, status }] of Object.entries(acceptedEnds)) {
    for (const stream of ['stdout', 'stderr'] as const) {
      it(`emits a late diagnostic once after draining ${stream} for ${endName}`, async () => {
        const subject = spawnSubject(new BoundaryWorker());
        const observed = outputEvents(subject);
        const seen = delivered(subject, stream, 'last\n');
        writeChild(subject, stream, 'last\n');
        await end(subject);
        await seen;
        subject.handle.stderr().on('data', () => subject.worker.fireError('reentered'));
        subject.worker.fireError('Uncaught Error: late');
        subject.worker.fireError('duplicate');
        await observed.closed;
        expect(observed.events).toEqual([
          `${stream}:last\n`,
          'stderr:Uncaught Error: late\n',
          `exit:${status}`,
          `close:${status}`,
        ]);
      });
    }
  }

  // A remains in flight on the other port. A writer interrupted in B may have posted either or
  // both frames. Hold A until the owner has handled B, without relying on cross-port scheduling.
  for (const first of ['SIGKILL', 'SIGTERM', 'exit'] as const) {
    for (const stream of ['stdout', 'stderr'] as const) {
      for (const post of ['none', 'raw', 'witness', 'both', 'committed'] as const) {
        it(`forced cut keeps A when ${first} interrupts ${stream} B after ${post}`, async () => {
          const subject = spawnSubject(new BoundaryWorker());
          const { handle, init, worker } = subject;
          const observed = outputEvents(subject);
          const other = stream === 'stdout' ? 'stderr' : 'stdout';
          const releaseA = await writeChildInFlight(subject, other, 'A');
          const state = init.spec.outputState;
          const words = new Int32Array(state);
          const b = new TextEncoder().encode('B');
          Atomics.store(words, 1, stream === 'stdout' ? 1 : 3);
          const raw = () => init.spec.stdio[stream].postMessage(b);
          const witness = () =>
            init.spec.stdio.ipc.postMessage(trustedOrderFrame(state, stream, 1));
          if (post === 'committed') {
            raw();
            witness();
            Atomics.store(words, stream === 'stdout' ? 2 : 3, 1);
          }
          const seen = (port: MessagePort) =>
            new Promise<void>((resolve) =>
              port.addEventListener('message', () => resolve(), { once: true }),
            );
          if (post === 'raw' || post === 'both') {
            const gotRaw = seen(handle.ports[stream]);
            raw();
            await gotRaw;
          }
          if (post === 'witness' || post === 'both') {
            const gotOrder = new Promise<void>((resolve) => {
              handle.ports.ipc.addEventListener('message', ({ data }) => {
                if (data.kind === 'control:stdio-order' && data.order === 1) resolve();
              });
            });
            witness();
            await gotOrder;
          }
          if (first === 'exit') await selfExit(subject, 3);
          if (first === 'SIGTERM') expect(handle.kill(first)).toBe(true);
          expect(handle.kill('SIGKILL')).toBe(true);
          expect.soft(worker.terminate).toHaveBeenCalledTimes(1);
          releaseA();
          await observed.closed;
          const status = first === 'exit' ? '3/null' : `null/${first}`;
          expect(observed.events).toEqual([
            `${other}:A`,
            ...(post === 'committed' ? [`${stream}:B`] : []),
            `exit:${status}`,
            `close:${status}`,
          ]);
        });
      }
    }
  }
  // A real admission on an odd count. Interrupt in the transport and let the writer keep
  // running through its count store, as Chromium can after terminate() returns.
  for (const stream of ['stdout', 'stderr'] as const) {
    for (const stop of ['raw', 'witness'] as const) {
      it(`a ${stream} writer finishing after the ${stop} post cannot take down its neighbour`, async () => {
        const subject = spawnSubject(new BoundaryWorker());
        const other = spawnSubject(new BoundaryWorker(), true, subject.manager);
        const observed = outputEvents(subject);
        const neighbour = outputEvents(other);
        writeChild(subject, stream, 'first');
        const release = await writeChildInFlight(
          subject,
          stream === 'stdout' ? 'stderr' : 'stdout',
          'A',
        );
        const port = subject.init.spec.stdio[stop === 'raw' ? stream : 'ipc'];
        const post = port.postMessage.bind(port);
        Object.defineProperty(port, 'postMessage', {
          value(frame: unknown) {
            post(frame);
            expect(subject.handle.kill('SIGTERM')).toBe(true);
            expect(subject.manager.kill(subject.handle.pid, 'SIGKILL')).toBe(true);
          },
        });
        const witnessed = new Promise<void>((resolve) => {
          subject.handle.ports.ipc.addEventListener('message', ({ data }) => {
            if (data.kind === 'control:stdio-order' && data.order === 2) resolve();
          });
        });
        writeChild(subject, stream, 'B');
        await witnessed;
        release();
        await observed.closed;
        expect(observed.events).toEqual([
          `${stream}:first`,
          stream === 'stdout' ? 'stderr:A' : 'stdout:A',
          'exit:null/SIGTERM',
          'close:null/SIGTERM',
        ]);
        writeChild(other, 'stdout', 'alive');
        expect(other.handle.kill()).toBe(true);
        await neighbour.closed;
        expect(neighbour.events).toEqual([
          'stdout:alive',
          'exit:null/SIGTERM',
          'close:null/SIGTERM',
        ]);
      });
    }
  }

  it('retiring an owner releases a stranded child cut without losing the accepted end', async () => {
    const owner = spawnSubject(new BoundaryWorker());
    const child = spawnSubject(new BoundaryWorker(), true, owner.manager, owner.handle.pid);
    const observed = outputEvents(child);
    const release = await writeChildInFlight(child, 'stdout', 'A');
    Atomics.store(new Int32Array(child.init.spec.outputState), 1, 3);
    await selfExit(child, 3);
    await selfExit(owner, 0);
    release();
    await observed.closed;
    expect(observed.events).toEqual(['stdout:A', 'exit:3/null', 'close:3/null']);
  });

  for (const retirement of ['normal', 'SIGTERM'] as const) {
    for (const childEnd of ['first-cut', 'accepted-exit'] as const) {
      it(`retiring a same-realm owner via ${retirement} releases a stranded physical child (${childEnd})`, async () => {
        const manager = new ProcessManager();
        let finishOwner!: () => void;
        const owner = manager.spawn(
          'same-realm-owner',
          (io) =>
            new Promise<void>((resolve) => {
              finishOwner = resolve;
              io.signal.addEventListener('abort', () => resolve(), { once: true });
            }),
        );
        const ownerClosed = new Promise<void>((resolve) => owner.once('close', () => resolve()));
        const child = spawnSubject(new BoundaryWorker(), true, manager, owner.pid);
        const observed = outputEvents(child);
        const release = await writeChildInFlight(child, 'stdout', 'A');
        const words = new Int32Array(child.init.spec.outputState);
        Atomics.store(words, 1, 3);
        if (childEnd === 'accepted-exit') await selfExit(child, 3);

        if (retirement === 'normal') finishOwner();
        else expect(owner.kill('SIGTERM')).toBe(true);
        await ownerClosed;

        expect(child.worker.terminate).toHaveBeenCalledTimes(1);
        expect(Atomics.load(words, 1)).toBe(0);
        release();
        await observed.closed;
        const expectedStatus = childEnd === 'accepted-exit' ? '3/null' : 'null/SIGTERM';
        expect(observed.events).toEqual([
          'stdout:A',
          `exit:${expectedStatus}`,
          `close:${expectedStatus}`,
        ]);
      });
    }
  }

  for (const route of ['remote', 'forwarded'] as const) {
    for (const retirement of ['normal', 'SIGTERM'] as const) {
      for (const deadline of [false, true] as const) {
        it(`retiring same-realm owner via ${retirement} honors physical child ${route} barrier, deadline=${deadline}`, async () => {
          const upstreamCalls: Array<{ method: string; payload: unknown }> = [];
          if (route === 'forwarded') {
            publishKernelSyncApi({
              call(method: string, payload: unknown) {
                upstreamCalls.push({ method, payload });
                return null;
              },
              callBinary() {
                throw new Error('unexpected binary call');
              },
            } as never);
          }
          try {
            const manager = new ProcessManager();
            let finishOwner!: () => void;
            let ownerStarted!: () => void;
            const started = new Promise<void>((resolve) => {
              ownerStarted = resolve;
            });
            const owner = manager.spawn('same-realm-owner', (io) => {
              ownerStarted();
              return new Promise<void>((resolve) => {
                finishOwner = resolve;
                io.signal.addEventListener('abort', () => resolve(), { once: true });
              });
            });
            await started;
            const ownerClosed = new Promise<void>((resolve) =>
              owner.once('close', () => resolve()),
            );
            const child = spawnSubject(new BoundaryWorker(), true, manager, owner.pid);
            let grand: number;
            if (route === 'remote') {
              grand = manager.reserveRemoteProcess(
                'grand',
                child.handle.pid,
                '/',
                child.handle.pid,
              );
            } else {
              grand = 41;
              manager.reserveForwardedProcess(
                grand,
                'grand',
                child.handle.pid,
                '/',
                child.handle.pid,
              );
            }
            manager.commitRemoteProcess(grand, child.handle.pid);
            const observed = outputEvents(child);
            const release = await writeChildInFlight(child, 'stdout', 'A');
            const words = new Int32Array(child.init.spec.outputState);
            Atomics.store(words, 1, 3);

            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            try {
              if (retirement === 'normal') finishOwner();
              else expect(owner.kill('SIGTERM')).toBe(true);
              await ownerClosed;

              expect(child.worker.terminate).not.toHaveBeenCalled();
              expect(Atomics.load(words, 0)).toBe(0);
              expect(Atomics.load(words, 1)).toBe(3);
              if (route === 'forwarded') expect(upstreamCalls).toEqual([]);

              if (!deadline) manager.settleRemoteProcess(grand, child.handle.pid, null, 'SIGTERM');
              await vi.advanceTimersByTimeAsync(deadline ? DESCENDANT_SETTLEMENT_DEADLINE_MS : 0);
            } finally {
              vi.useRealTimers();
            }

            expect(child.worker.terminate).toHaveBeenCalledTimes(1);
            expect(Atomics.load(words, 1)).toBe(0);
            release();
            await observed.closed;
            expect(observed.events).toEqual([
              'stdout:A',
              ...(deadline ? [`stderr:${settlementWarning(child.handle.pid)}\n`] : []),
              'exit:null/SIGTERM',
              'close:null/SIGTERM',
            ]);
            if (route === 'forwarded') {
              expect(upstreamCalls.map((call) => call.method)).toEqual(
                deadline ? ['process.peer-death'] : [],
              );
            }
          } finally {
            if (route === 'forwarded') Reflect.deleteProperty(globalThis, KERNEL_SYNC_CALL_KEY);
          }
        });
      }
    }
  }

  // The route can attest posting, not when the receiving manager starts its cut. A grandchild
  // holds that cut back. Use real control frames in both directions and a committed prefix in flight.
  for (const route of ['remote', 'forwarded']) {
    for (const timing of ['before', 'across', 'after', 'none']) {
      it(`${route} SIGKILL ${timing} the descendant barrier stops only once`, async () => {
        const host = spawnSubject(new BoundaryWorker());
        const root = host.manager;
        const pm = new ProcessManager();
        const localRoot = spawnSubject(new BoundaryWorker(), true, pm);
        const target = spawnSubject(new BoundaryWorker(), true, pm, localRoot.handle.pid);
        const observed = outputEvents(target);
        const pid = target.handle.pid;
        const owner = host.handle.pid;
        if (route === 'remote')
          expect(root.reserveRemoteProcess('node', owner, '/', owner)).toBe(pid);
        else root.reserveForwardedProcess(pid, 'node', owner, '/', owner);
        root.commitRemoteProcess(pid, owner);
        const grand = pm.reserveRemoteProcess('grand', pid, '/', pid);
        pm.commitRemoteProcess(grand, pid);
        const release = await writeChildInFlight(target, 'stdout', 'A');
        writeChild(target, 'stderr', 'B');
        const words = new Int32Array(target.init.spec.outputState);
        Atomics.store(words, 1, 2);
        const controls: string[] = [];
        async function relay(...signals: string[]) {
          const received = new Promise<void>((resolve) => {
            host.init.spec.stdio.ipc.onmessage = ({ data }) => {
              if (data.kind === 'ipc:message') return resolve();
              controls.push(data.signal);
              pm.kill(data.pid, data.signal, data.cascade);
            };
          });
          for (const signal of signals) expect(root.kill(pid, signal)).toBe(true);
          host.handle.send('through');
          await received;
        }
        await relay('SIGTERM', 'SIGTERM');
        if (timing === 'before' || timing === 'across') await relay('SIGKILL');
        expect(Atomics.load(words, 0)).toBe(0);
        expect(target.worker.terminate).not.toHaveBeenCalled();
        pm.settleRemoteProcess(grand, pid, null, 'SIGTERM');
        await relay();
        expect(Atomics.load(words, 0)).not.toBe(0);
        if (timing === 'after' || timing === 'across') await relay('SIGKILL', 'SIGKILL');
        const forced = timing !== 'none';
        expect(controls).toEqual(forced ? ['SIGTERM', 'SIGKILL'] : ['SIGTERM']);
        expect.soft(target.worker.terminate).toHaveBeenCalledTimes(Number(forced));
        expect.soft(Atomics.load(words, 1)).toBe(forced ? 0 : 2);
        if (Atomics.load(words, 1)) {
          Atomics.store(words, 1, 0);
          Atomics.notify(words, 1);
        }
        release();
        await observed.closed;
        expect(observed.events).toEqual([
          'stdout:A',
          'stderr:B',
          'exit:null/SIGTERM',
          'close:null/SIGTERM',
        ]);
        root.settleRemoteProcess(pid, owner, null, 'SIGTERM');
        host.handle.kill();
        localRoot.handle.kill();
      });
    }
  }

  it.each([true, false])(
    'acknowledges a forwarded PID at owner exit only if previously accepted: %s',
    async (accepted) => {
      const subject = spawnSubject(new BoundaryWorker());
      const { handle, manager } = subject;
      const obs = outputEvents(subject);
      manager.reserveForwardedProcess(41, 'node', handle.pid, '/', handle.pid);
      manager.commitRemoteProcess(41, handle.pid);
      if (accepted) expect(manager.kill(41, 'SIGTERM')).toBe(true);
      let ack: boolean | undefined;
      handle.on('exit', () => {
        ack = manager.kill(41, 'SIGKILL');
        manager.settleRemoteProcess(41, handle.pid, null, 'SIGTERM');
      });
      await selfExit(subject, 0);
      await obs.closed;
      expect(ack).toBe(accepted);
      expect(manager.kill(41, 'SIGKILL')).toBe(false);
    },
  );

  for (const first of ['SIGKILL', 'SIGTERM']) {
    for (const released of [false, true]) {
      it(`one stop admission during ${first} drain, released=${released}`, async () => {
        const subject = spawnSubject(new BoundaryWorker());
        const { manager, handle, worker } = subject;
        const obs = outputEvents(subject);
        const release = await writeChildInFlight(subject, 'stdout', 'A');
        writeChild(subject, 'stderr', 'B');
        const words = new Int32Array(subject.init.spec.outputState);
        Atomics.store(words, 1, 2);
        if (released) markRealmExiting(true);
        try {
          if (first === 'SIGTERM') expect(handle.kill(first)).toBe(true);
          expect(handle.kill('SIGKILL')).toBe(true);
          expect.soft(handle.kill('SIGKILL')).toBe(false);
          expect(manager.kill(handle.pid, 'SIGKILL')).toBe(true);
          expect(handle.kill('SIGTERM')).toBe(false);
          expect(worker.terminate).toHaveBeenCalledTimes(released ? 0 : 1);
          expect(Atomics.load(words, 1)).toBe(released ? 2 : 0);
          expect(obs.events).toEqual([]);
        } finally {
          if (released) markRealmExiting(false);
        }
        expect(worker.terminate).toHaveBeenCalledTimes(1);
        release();
        await obs.closed;
        expect(obs.events).toEqual([
          'stdout:A',
          'stderr:B',
          `exit:null/${first}`,
          `close:null/${first}`,
        ]);
      });
    }
  }

  for (const intervening of ['error', 'self-exit', 'none']) {
    for (const deadline of [false, true]) {
      it(`defers one escalation through ${intervening} until descendant settlement, deadline=${deadline}`, async () => {
        const subject = spawnSubject(new BoundaryWorker());
        const { handle, worker, manager } = subject;
        const observed = outputEvents(subject);
        const pid = manager.reserveRemoteProcess('grand', handle.pid, '/', handle.pid);
        manager.commitRemoteProcess(pid, handle.pid);
        const release = await writeChildInFlight(subject, 'stdout', 'A');
        const words = new Int32Array(subject.init.spec.outputState);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          expect(handle.kill('SIGTERM')).toBe(true);
          expect(handle.kill('SIGKILL')).toBe(true);
          if (intervening === 'error') worker.fireError('Uncaught Error: before settlement');
          if (intervening === 'self-exit') await selfExit(subject, 3);
          expect(worker.terminate).not.toHaveBeenCalled();
          expect(Atomics.load(words, 0)).toBe(0);
          writeChild(subject, 'stderr', 'B');
          Atomics.store(words, 1, 2);
          if (!deadline) manager.settleRemoteProcess(pid, handle.pid, null, 'SIGTERM');
          await vi.advanceTimersByTimeAsync(deadline ? DESCENDANT_SETTLEMENT_DEADLINE_MS : 0);
        } finally {
          vi.useRealTimers();
        }
        expect(worker.terminate).toHaveBeenCalledTimes(1);
        expect(Atomics.load(words, 1)).toBe(0);
        expect(observed.events).toEqual([]);
        release();
        await observed.closed;
        expect(observed.events).toEqual([
          'stdout:A',
          'stderr:B',
          ...(intervening === 'error' ? ['stderr:Uncaught Error: before settlement\n'] : []),
          ...(deadline ? [`stderr:${settlementWarning(handle.pid)}\n`] : []),
          'exit:null/SIGTERM',
          'close:null/SIGTERM',
        ]);
      });
    }
  }

  it.each(['close', 'exit'])(
    'a sealed peer %s bypasses the descendant barrier with one pending escalation',
    async (end) => {
      const subject = spawnSubject(new BoundaryWorker());
      const { handle, worker, manager } = subject;
      const observed = outputEvents(subject);
      const pid = manager.reserveRemoteProcess('grand', handle.pid, '/', handle.pid);
      manager.commitRemoteProcess(pid, handle.pid);
      const release = await writeChildInFlight(subject, 'stdout', 'A');
      expect(handle.kill('SIGTERM')).toBe(true);
      expect(handle.kill('SIGKILL')).toBe(true);
      if (end === 'exit') {
        expect(sealWorkerOutput(subject.init.spec.outputState)).toBe(true);
        worker.fire('message', attestedExit(worker, 0));
      } else {
        const target = { postMessage: vi.fn(), close: vi.fn() };
        installWorkerPeerCloseAttestation(target, subject.init.spec);
        const seen = new Promise<void>((resolve) =>
          handle.ports.ipc.addEventListener('message', ({ data }) => {
            if (data.kind === 'control:peer-closing') resolve();
          }),
        );
        target.close();
        await seen;
      }
      expect(worker.terminate).toHaveBeenCalledTimes(1);
      release();
      await observed.closed;
      expect(observed.events).toEqual(['stdout:A', 'exit:null/SIGTERM', 'close:null/SIGTERM']);
    },
  );

  function settlementWarning(pid: number): string {
    return `Worker PID ${pid} did not report descendant settlement within ${DESCENDANT_SETTLEMENT_DEADLINE_MS}ms; terminating it physically`;
  }

  for (const timeout of [false, true]) {
    for (const report of ['independent', 'same text', 'absent']) {
      it(`orders the Worker report (${report}) after settlement, timeout=${timeout}`, async () => {
        const subject = spawnSubject(new BoundaryWorker());
        const { handle, manager, worker } = subject;
        const obs = outputEvents(subject);
        const pid = manager.reserveRemoteProcess('grand', handle.pid, '/', handle.pid);
        manager.commitRemoteProcess(pid, handle.pid);
        const release = await writeChildInFlight(subject, 'stdout', 'A');
        writeChild(subject, 'stderr', 'B');
        const warning = settlementWarning(handle.pid);
        const message = report === 'same text' ? warning : 'Uncaught Error: late';
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          expect(handle.kill('SIGTERM')).toBe(true);
          if (!timeout) manager.settleRemoteProcess(pid, handle.pid, null, 'SIGTERM');
          await vi.advanceTimersByTimeAsync(DESCENDANT_SETTLEMENT_DEADLINE_MS);
        } finally {
          vi.useRealTimers();
        }
        expect(Atomics.load(new Int32Array(subject.init.spec.outputState), 0)).not.toBe(0);
        if (report !== 'absent') {
          handle.stderr().on('data', () => worker.fireError('reentrant'));
          worker.fireError(message);
          worker.fireError('repeat');
        }
        release();
        await obs.closed;
        expect(obs.events).toEqual([
          'stdout:A',
          'stderr:B',
          ...(timeout ? [`stderr:${warning}\n`] : []),
          ...(report === 'absent' ? [] : [`stderr:${message}\n`]),
          'exit:null/SIGTERM',
          'close:null/SIGTERM',
        ]);
      });
    }
  }

  for (const kind of [
    'invalid active',
    'broken during wait',
    'bad count',
    'bad control seal',
    'intact',
  ]) {
    it(`reports a forced cut failure once through reentry: ${kind}`, async () => {
      const subject = spawnSubject(new BoundaryWorker());
      const obs = outputEvents(subject);
      const { handle, manager } = subject;
      const words = new Int32Array(subject.init.spec.outputState);
      handle.stderr().on('data', () => manager.kill(handle.pid, 'SIGKILL'));
      const first = kind === 'invalid active' ? 'SIGKILL' : 'SIGTERM';
      Atomics.store(words, 1, first === 'SIGKILL' ? 99 : 1);
      if (first === 'SIGTERM') expect(handle.kill(first)).toBe(true);
      if (kind === 'broken during wait') Atomics.store(words, 0, 3);
      if (kind === 'bad count') Atomics.store(words, 2, -1);
      if (kind === 'bad control seal') Atomics.store(words, 6, 2);
      expect(handle.kill('SIGKILL')).toBe(true);
      await obs.closed;
      const diagnostics = obs.events.filter((e) => e.startsWith('stderr:'));
      const diagnostic = {
        'invalid active': 'has invalid active value 99',
        'broken during wait': 'is broken after an order witness post failure',
        'bad count': 'has invalid committed counts -1/0',
        'bad control seal': 'has invalid control seal 2',
        intact: null,
      }[kind];
      expect(diagnostics).toEqual(diagnostic ? [`stderr:Worker output state ${diagnostic}\n`] : []);
      expect(obs.events.slice(-2)).toEqual([`exit:null/${first}`, `close:null/${first}`]);
    });
  }

  for (const first of ['global', 'frame', 'kill'] as const) {
    it(`a broken state reported by ${first} stays loud once with repeated frames`, async () => {
      const subject = spawnSubject(new BoundaryWorker());
      const { worker, handle, init } = subject;
      const obs = outputEvents(subject);
      const broken = 'Worker output state is broken after an order witness post failure\n';
      Atomics.store(new Int32Array(init.spec.outputState), 0, 3);
      if (first === 'kill') {
        expect(handle.kill('SIGKILL')).toBe(true);
        expect.soft(worker.terminate).toHaveBeenCalledTimes(1);
      }
      if (first === 'global') worker.fireError('Uncaught Error: real');
      worker.fire('message', {});
      worker.fire('message', {});
      worker.fireError('Uncaught Error: real');
      await obs.closed;
      const status = first === 'kill' ? 'null/SIGKILL' : '1/null';
      const errors =
        first === 'global'
          ? [`stderr:Uncaught Error: real\n${broken}`]
          : [`stderr:${broken}`, ...(first === 'frame' ? ['stderr:Uncaught Error: real\n'] : [])];
      expect(obs.events).toEqual([...errors, `exit:${status}`, `close:${status}`]);
    });
  }

  it('reports the child seal on the public uncaught-error subscription', () => {
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const spawned = spawnKernelWorker(
      {
        entry: { kind: 'source', code: '', sourceUrl: '/test.js' },
        argv: [],
        env: {},
        cwd: '/',
      },
      { pid: 20, ppid: 1 },
    );
    const seen = vi.fn();
    spawned.onUncaughtError(seen);
    sealWorkerOutput(spawned.spec.outputState);
    worker.fireError('uncaught');
    spawned.terminate();
    expect(seen).toHaveBeenCalledWith('uncaught\n', true);
  });

  for (const stream of ['stdout', 'stderr'] as const) {
    it(`does not project a delayed ${stream} suffix while the cut waiter resumes`, async () => {
      const subject = orderedReceiverSubject();
      const { state, receiver } = subject;
      const words = new Int32Array(state);
      Atomics.store(words, 1, stream === 'stdout' ? 1 : 3);
      await deliverRawOutput(subject, stream, new TextEncoder().encode('B'));
      const cut = cutWorkerOutput(state);
      workerStdioDrain.releaseWorkerOutputWriter(state);
      receiver.acceptOrderFrame(trustedOrderFrame(state, stream, 0));
      receiver.cut(await cut);
      expect(subject.chunks).toEqual([]);
      expect(subject.errors).toEqual([]);
      expect(subject.drained.count).toBe(1);
    });

    it(`keeps a ${stream} pair projected before the count, once`, async () => {
      const subject = spawnSubject(new BoundaryWorker());
      const observed = outputEvents(subject);
      const state = subject.init.spec.outputState;
      const ready = delivered(subject, stream, 'B');
      Atomics.store(new Int32Array(state), 1, stream === 'stdout' ? 1 : 3);
      subject.init.spec.stdio[stream].postMessage(new TextEncoder().encode('B'));
      subject.init.spec.stdio.ipc.postMessage(trustedOrderFrame(state, stream, 0));
      await ready;
      expect(subject.handle.kill('SIGTERM')).toBe(true);
      expect(subject.handle.kill('SIGKILL')).toBe(true);
      await observed.closed;
      expect(observed.events).toEqual([`${stream}:B`, 'exit:null/SIGTERM', 'close:null/SIGTERM']);
    });
    for (const fault of [
      'valid',
      'duplicate raw',
      'duplicate witness',
      'wrong stream',
      'committed',
      'stale',
      'malformed',
    ] as const) {
      it(`interruption of ${stream} allows only the unfinished suffix: ${fault}`, async () => {
        const subject = orderedReceiverSubject();
        const { state, receiver } = subject;
        const words = new Int32Array(state);
        const other = stream === 'stdout' ? 'stderr' : 'stdout';
        const bytes = new TextEncoder().encode('B');
        // A was committed. B's raw post and witness are behind the forced cut.
        Atomics.store(words, other === 'stdout' ? 2 : 3, 1);
        Atomics.store(words, 1, stream === 'stdout' ? 1 : 3);
        receiver.acceptOrderFrame(trustedOrderFrame(state, other, 0));
        const cut = cutWorkerOutput(state);
        if (fault === 'committed') Atomics.store(words, stream === 'stdout' ? 2 : 3, 1);
        workerStdioDrain.releaseWorkerOutputWriter(state);
        // A thread still executing after terminate cannot change the parent's decision.
        Atomics.store(words, stream === 'stdout' ? 2 : 3, 1);
        receiver.cut(await cut);
        if (fault === 'wrong stream') {
          await deliverRawOutput(subject, other, new TextEncoder().encode('A'));
          await deliverRawOutput(subject, other, bytes);
        } else {
          await deliverRawOutput(subject, stream, fault === 'malformed' ? 'bad' : bytes);
          receiver.acceptOrderFrame(trustedOrderFrame(state, stream, fault === 'stale' ? 0 : 1));
          if (fault === 'duplicate raw' || fault === 'committed')
            await deliverRawOutput(subject, stream, bytes);
          if (fault === 'duplicate witness')
            receiver.acceptOrderFrame(trustedOrderFrame(state, stream, 2));
        }
        if (fault !== 'valid') {
          expect(subject.errors).toHaveLength(1);
          return;
        }
        expect(subject.drained.count).toBe(0);
        await deliverRawOutput(subject, other, new TextEncoder().encode('A'));
        expect(subject.chunks).toEqual([`${other}:A`]);
        expect(subject.errors).toEqual([]);
        expect(subject.drained.count).toBe(1);
      });
    }
  }

  it('a called-off exit physically stops the released writer and ends its pending cut', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = outputEvents(subject);
    const release = await writeChildInFlight(subject, 'stderr', 'A');
    const words = new Int32Array(subject.init.spec.outputState);
    Atomics.store(words, 1, 1);
    markRealmExiting(true);
    try {
      expect(subject.handle.kill('SIGKILL')).toBe(true);
      expect(subject.worker.terminate).not.toHaveBeenCalled();
      expect(Atomics.load(words, 1)).toBe(1);
    } finally {
      markRealmExiting(false);
    }
    expect(subject.worker.terminate).toHaveBeenCalledTimes(1);
    release();
    await observed.closed;
    expect(observed.events).toEqual(['stderr:A', 'exit:null/SIGKILL', 'close:null/SIGKILL']);
  });

  // The receiver can project two streams in one turn. Their flowing Readables drain independently.
  for (const first of ['stderr', 'stdout'] as const) {
    for (const order of [
      'report',
      'deadline',
      'report then deadline',
      'deadline then report',
      'reentry',
      'kill',
    ]) {
      it(`consumer sees ${first} A then B before diagnostics: ${order}`, async () => {
        const subject = spawnSubject(new BoundaryWorker());
        const { handle, worker, manager } = subject;
        const observed = outputEvents(subject);
        const second = first === 'stdout' ? 'stderr' : 'stdout';
        const release = await writeChildInFlight(subject, first, 'A');
        const raw = new Promise<void>((resolve) =>
          handle.ports[second].addEventListener('message', () => resolve(), { once: true }),
        );
        const witness = new Promise<void>((resolve) =>
          handle.ports.ipc.addEventListener('message', ({ data }) => {
            if (data.kind === 'control:stdio-order' && data.order === 1) resolve();
          }),
        );
        writeChild(subject, second, 'B');
        await Promise.all([raw, witness]);
        const report = 'stderr:real\n';
        const warning = `stderr:${settlementWarning(handle.pid)}\n`;
        const expected: string[] = [];
        const fail = () => worker.fireError('real');
        const deadline = order.includes('deadline');
        if (deadline) {
          const pid = manager.reserveRemoteProcess('grand', handle.pid, '/', handle.pid);
          manager.commitRemoteProcess(pid, handle.pid);
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          try {
            handle.kill('SIGTERM');
            if (order === 'report then deadline') {
              fail();
              expected.push(report);
            }
            await vi.advanceTimersByTimeAsync(DESCENDANT_SETTLEMENT_DEADLINE_MS);
            expected.push(warning);
          } finally {
            vi.useRealTimers();
          }
        }
        if (order === 'kill') handle.kill('SIGKILL');
        if (order === 'reentry') {
          handle.kill('SIGTERM');
          handle[first]().once('data', fail);
          expected.push(report);
        }
        if (order === 'report' || order === 'deadline then report') {
          fail();
          expected.push(report);
        }
        release();
        await observed.closed;
        const status =
          order === 'report' ? '1/null' : order === 'kill' ? 'null/SIGKILL' : 'null/SIGTERM';
        expect(observed.events).toEqual([
          `${first}:A`,
          `${second}:B`,
          ...expected,
          `exit:${status}`,
          `close:${status}`,
        ]);
      });
    }
  }

  for (const first of ['kill', 'sealed exit', 'sealed close', 'settled', 'timeout']) {
    it(`only a live descendant barrier can warn during a delayed drain: ${first}`, async () => {
      const subject = spawnSubject(new BoundaryWorker());
      const { handle, worker, manager, init } = subject;
      const observed = outputEvents(subject);
      const release = await writeChildInFlight(subject, 'stdout', 'A');
      const pid = manager.reserveRemoteProcess('grand', handle.pid, '/', handle.pid);
      manager.commitRemoteProcess(pid, handle.pid);
      const signal = first === 'kill' ? 'SIGKILL' : 'SIGTERM';
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        handle.kill(signal);
        if (first === 'sealed exit') {
          sealWorkerOutput(init.spec.outputState);
          worker.fire('message', attestedExit(worker, 0));
        }
        if (first === 'sealed close') {
          const target = { postMessage: vi.fn(), close: vi.fn() };
          installWorkerPeerCloseAttestation(target, init.spec);
          const seen = new Promise<void>((resolve) =>
            handle.ports.ipc.addEventListener('message', ({ data }) => {
              if (data.kind === 'control:peer-closing') resolve();
            }),
          );
          target.close();
          await seen;
        }
        if (first === 'settled') manager.settleRemoteProcess(pid, handle.pid, null, signal);
        await vi.advanceTimersByTimeAsync(0);
        expect.soft(vi.getTimerCount()).toBe(Number(first === 'timeout'));
        await vi.advanceTimersByTimeAsync(DESCENDANT_SETTLEMENT_DEADLINE_MS);
      } finally {
        vi.useRealTimers();
      }
      release();
      await observed.closed;
      expect(observed.events).toEqual([
        'stdout:A',
        ...(first === 'timeout' ? [`stderr:${settlementWarning(handle.pid)}\n`] : []),
        `exit:null/${signal}`,
        `close:null/${signal}`,
      ]);
    });
  }

  for (const released of [false, true]) {
    it(`retiring an owner stops the first stranded child cut, released=${released}`, async () => {
      const owner = spawnSubject(new BoundaryWorker());
      const child = spawnSubject(new BoundaryWorker(), true, owner.manager, owner.handle.pid);
      const observed = outputEvents(child);
      const release = await writeChildInFlight(child, 'stderr', 'A');
      const words = new Int32Array(child.init.spec.outputState);
      Atomics.store(words, 1, 1);
      if (released) markRealmExiting(true);
      try {
        await selfExit(owner, 0);
        if (released) expect(child.worker.terminate).not.toHaveBeenCalled();
      } finally {
        if (released) markRealmExiting(false);
      }
      expect.soft(child.worker.terminate).toHaveBeenCalledTimes(1);
      expect.soft(Atomics.load(words, 1)).toBe(0);
      if (Atomics.load(words, 1)) child.handle.kill('SIGKILL'); // clean up a failed admission
      release();
      await observed.closed;
      expect(observed.events).toEqual(['stderr:A', 'exit:null/SIGTERM', 'close:null/SIGTERM']);
      expect(owner.manager.get(child.handle.pid)).toBeNull();
    });
  }

  it('reports a broken state once when repeated frames reenter after drain', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = outputEvents(subject);
    const release = await writeChildInFlight(subject, 'stdout', 'A');
    subject.handle.kill('SIGTERM');
    subject.handle.stdout().once('data', () => {
      Atomics.store(new Int32Array(subject.init.spec.outputState), 0, 3);
      subject.worker.fire('message', {});
      subject.worker.fire('message', {});
      subject.worker.fireError('real');
    });
    release();
    await observed.closed;
    expect(observed.events).toEqual([
      'stdout:A',
      'stderr:Worker output state is broken after an order witness post failure\n',
      'stderr:real\n',
      'exit:null/SIGTERM',
      'close:null/SIGTERM',
    ]);
  });

  // #649 seal: the wait ends once the child recorded it — the seal is already queued then.
  it('drains to the seal when SIGTERM lands after the child recorded it', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);
    subject.handle.on('message', (message) => observed.events.push(`message:${String(message)}`));
    subject.init.spec.stdio.ipc.postMessage({ kind: 'ipc:message', payload: 'before-exit' });

    // The exit message is still in flight when the parent's SIGTERM lands.
    finalizeWorkerEntry(
      { postMessage: () => void subject.handle.kill('SIGTERM'), close() {} },
      subject.init.spec,
      { threw: false, code: 0 },
    );
    await observed.closed;

    expect(observed.events).toEqual([
      'message:before-exit',
      'exit:null/SIGTERM',
      'close:null/SIGTERM',
    ]);
  });

  it('drains to the seal when the Worker crashes after the child recorded it', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);
    subject.handle.on('message', (message) => observed.events.push(`message:${String(message)}`));
    subject.init.spec.stdio.ipc.postMessage({ kind: 'ipc:message', payload: 'before-exit' });

    finalizeWorkerEntry(
      { postMessage: () => subject.worker.fireError('crash after the seal'), close() {} },
      subject.init.spec,
      { threw: false, code: 0 },
    );
    await observed.closed;

    expect(observed.events).toEqual(['message:before-exit', 'exit:1/null', 'close:1/null']);
  });

  it('posts one seal across a second finalize', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);
    let stderr = '';
    subject.handle.stderr().on('data', (chunk: unknown) => {
      stderr += decodeOutputChunk(chunk);
    });
    // The bootstrap's own wrap (`publishProcessSpec`).
    watchWorkerControlClose(subject.init.spec.stdio.ipc);
    const target = {
      postMessage: (message: unknown) => subject.worker.fire('message', message),
      close() {},
    };

    finalizeWorkerEntry(target, subject.init.spec, { threw: false, code: 0 });
    finalizeWorkerEntry(target, subject.init.spec, { threw: false, code: 0 });
    await observed.closed;

    expect(observed.events).toEqual(['exit:0/null', 'close:0/null']);
    expect(stderr).toBe('');
  });

  // A guest reaches the raw control port (`__riftyProcessSpec__`), not the attestation.
  it('fails a guest seal without the attestation as a protocol error', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);
    let stderr = '';
    subject.handle.stderr().on('data', (chunk: unknown) => {
      stderr += decodeOutputChunk(chunk);
    });

    subject.init.spec.stdio.ipc.postMessage({ kind: 'control:sealed', attestation: 'forged' });
    await observed.closed;

    expect(observed.events).toEqual(['exit:1/null', 'close:1/null']);
    expect(stderr).toBe('Worker control seal has invalid provenance\n');
  });

  it('settles the parent when posting the sealed exit frame fails', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);

    try {
      finalizeWorkerEntry(
        {
          postMessage() {
            throw new Error('injected sealed exit post failure');
          },
          close() {},
        },
        subject.init.spec,
        { threw: false, code: 0 },
      );
    } catch {
      // The child-side throw is independent of finite parent settlement.
    }

    expect(await closesWithin(observed.closed)).toBe('closed');
    expect(observed.events.filter((event) => event.startsWith('close:'))).toHaveLength(1);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  it('settles the parent when posting the sealed peer-close attestation fails', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    subject.handle.stdout().on('data', (chunk: unknown) => {
      observed.events.push(`stdout:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.stdout().on('end', () => {
      observed.events.push('stdout:end');
    });
    bindDesiredWorkerStdioOutput(
      subject.init.spec.stdio.stdout,
      subject.init.spec.outputState,
      'stdout',
      subject.init.spec.stdio.ipc,
    ).write(new TextEncoder().encode('last-output'));
    Object.defineProperty(subject.init.spec.stdio.ipc, 'postMessage', {
      configurable: true,
      value() {
        throw new Error('injected peer-close attestation failure');
      },
    });
    const nativeClose = vi.fn();
    const target = {
      postMessage: (message: unknown) => subject.worker.fire('message', message),
      close: nativeClose,
    };
    installWorkerPeerCloseAttestation(target, subject.init.spec);
    // The realm's programs run without it (ADR-0634).
    Reflect.set(target, 'postMessage', undefined);

    expect(() => target.close()).not.toThrow();

    expect(await closesWithin(observed.closed)).toBe('closed');
    expect(observed.events).toHaveLength(4);
    expect(observed.events[0]).toBe('stdout:last-output');
    expect(observed.events).toContain('stdout:end');
    expect(observed.events).toContain('exit:1/null');
    expect(observed.events).toContain('close:1/null');
    expect(observed.events.indexOf('stdout:end')).toBeLessThan(
      observed.events.indexOf('close:1/null'),
    );
    expect(observed.events.indexOf('exit:1/null')).toBeLessThan(
      observed.events.indexOf('close:1/null'),
    );
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
    expect(nativeClose).toHaveBeenCalledTimes(1);
  });

  it('does not send a child terminal fallback after the parent already cut output', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    expect(cutWorkerOutput(subject.init.spec.outputState)).toEqual({
      stdout: 0,
      stderr: 0,
    });
    const postMessage = vi.fn();
    const nativeClose = vi.fn();
    const ipcPostMessage = vi.spyOn(subject.init.spec.stdio.ipc, 'postMessage');
    const target = { postMessage, close: nativeClose };
    installWorkerPeerCloseAttestation(target, subject.init.spec);

    target.close();

    expect(postMessage).not.toHaveBeenCalled();
    expect(ipcPostMessage).not.toHaveBeenCalled();
    expect(nativeClose).toHaveBeenCalledTimes(1);
    expect(subject.handle.kill('SIGTERM')).toBe(true);
    await observed.closed;
  });

  it('closes the realm and throws when both sealed terminal transports fail', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    Object.defineProperty(subject.init.spec.stdio.ipc, 'postMessage', {
      configurable: true,
      value() {
        throw new Error('injected peer-close attestation failure');
      },
    });
    const nativeClose = vi.fn();
    const target = {
      postMessage() {
        throw new Error('injected global terminal failure');
      },
      close: nativeClose,
    };
    installWorkerPeerCloseAttestation(target, subject.init.spec);

    expect(() => target.close()).toThrow('injected global terminal failure');
    expect(nativeClose).toHaveBeenCalledTimes(1);

    subject.worker.fireError('physical worker death after both transports failed');
    expect(await closesWithin(observed.closed)).toBe('closed');
  });

  it('uses one child seal even when closing one raw output port fails', async () => {
    const subject = spawnSubject(new BoundaryWorker(), false);
    const observed = observeTerminal(subject.handle);
    const stdout = subject.init.spec.stdio.stdout;
    Object.defineProperty(stdout, 'close', {
      configurable: true,
      value() {
        throw new DOMException('injected stdout close failure', 'InvalidStateError');
      },
    });

    finalizeWorkerEntry(
      {
        postMessage: (message) => subject.worker.fire('message', message),
        close() {},
      },
      subject.init.spec,
      { threw: false, code: 0 },
    );

    const winner = await closesWithin(observed.closed);

    expect.soft(winner).toBe('closed');
    expect(observed.events.filter((event) => event.startsWith('close:'))).toHaveLength(1);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
    expect(subject.worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('treats an identical duplicate sealed exit as idempotent', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);

    sealWorkerOutput(subject.init.spec.outputState);
    subject.worker.fire('message', attestedExit(subject.worker, 0) as unknown as MessageEvent);
    subject.worker.fire('message', attestedExit(subject.worker, 0) as unknown as MessageEvent);

    await observed.closed;

    expect(observed.events).toEqual(['exit:0/null', 'close:0/null']);
    expect(subject.handle.exitCode).toBe(0);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  it('keeps the first child-sealed terminal code and settles exactly once', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    bindDesiredWorkerStdioOutput(
      subject.init.spec.stdio.stdout,
      subject.init.spec.outputState,
      'stdout',
      subject.init.spec.stdio.ipc,
    ).write(new TextEncoder().encode('queued-before-exit'));

    sealWorkerOutput(subject.init.spec.outputState);
    subject.worker.fire('message', attestedExit(subject.worker, 7) as unknown as MessageEvent);
    subject.worker.fire('message', attestedExit(subject.worker, 0) as unknown as MessageEvent);

    await observed.closed;

    expect(observed.events).toEqual(['exit:7/null', 'close:7/null']);
    expect(subject.handle.exitCode).toBe(7);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  it('ProcessManager restores authenticated cross-stream order before terminal drain', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const childStdout = subject.init.spec.stdio.stdout;
    const childStderr = subject.init.spec.stdio.stderr;
    const childControl = subject.init.spec.stdio.ipc;
    const nativeStdoutPost = childStdout.postMessage.bind(childStdout);
    const nativeStderrPost = childStderr.postMessage.bind(childStderr);
    const nativeControlPost = childControl.postMessage.bind(childControl);
    const capturedStdout: unknown[] = [];
    const capturedStderr: unknown[] = [];
    const capturedOrder: unknown[] = [];
    const userMessages: unknown[] = [];
    subject.handle.on('message', (message) => userMessages.push(message));
    Object.defineProperty(childStdout, 'postMessage', {
      configurable: true,
      value: (frame: unknown) => capturedStdout.push(frame),
    });
    Object.defineProperty(childStderr, 'postMessage', {
      configurable: true,
      value: (frame: unknown) => capturedStderr.push(frame),
    });
    Object.defineProperty(childControl, 'postMessage', {
      configurable: true,
      value: (frame: unknown) => capturedOrder.push(frame),
    });

    const stdout = bindDesiredWorkerStdioOutput(
      childStdout,
      subject.init.spec.outputState,
      'stdout',
      childControl,
    );
    const stderr = bindDesiredWorkerStdioOutput(
      childStderr,
      subject.init.spec.outputState,
      'stderr',
      childControl,
    );
    stdout.write(new TextEncoder().encode('out-0'));
    stderr.write(new TextEncoder().encode('err-1'));
    stdout.write(new TextEncoder().encode('out-2'));
    expect(capturedStdout).toStrictEqual([
      new TextEncoder().encode('out-0'),
      new TextEncoder().encode('out-2'),
    ]);
    expect(capturedStderr).toStrictEqual([new TextEncoder().encode('err-1')]);

    const events: string[] = [];
    subject.handle.stdout().on('data', (chunk: unknown) => {
      events.push(`stdout:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.stderr().on('data', (chunk: unknown) => {
      events.push(`stderr:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.stdout().on('end', () => events.push('stdout:end'));
    subject.handle.stderr().on('end', () => events.push('stderr:end'));
    subject.handle.on('exit', (code, signal) => {
      events.push(`exit:${String(code)}/${String(signal)}`);
    });
    const closed = new Promise<void>((resolve) => {
      subject.handle.on('close', (code, signal) => {
        events.push(`close:${String(code)}/${String(signal)}`);
        resolve();
      });
    });

    const deliver = async (
      receiver: MessagePort,
      post: (frame: unknown) => void,
      frame: unknown,
    ): Promise<void> => {
      const arrived = new Promise<void>((resolve) => {
        receiver.addEventListener('message', () => resolve(), { once: true });
      });
      post(frame);
      await arrived;
    };

    expect.soft(capturedOrder).toHaveLength(3);
    if (capturedOrder.length !== 3) {
      subject.worker.fireError('ADR-0340 expected RED cleanup');
      await closed;
      return;
    }

    expect(sealWorkerOutput(subject.init.spec.outputState)).toBe(true);
    subject.worker.fire('message', attestedExit(subject.worker, 0));
    expect(events).toEqual([]);

    await deliver(subject.handle.ports.stderr, nativeStderrPost, capturedStderr[0]);
    expect.soft(events).toEqual([]);
    await deliver(subject.handle.ports.stdout, nativeStdoutPost, capturedStdout[0]);
    expect.soft(events).toEqual([]);
    await deliver(subject.handle.ports.stdout, nativeStdoutPost, capturedStdout[1]);
    expect.soft(events).toEqual([]);
    await deliver(subject.handle.ports.ipc, nativeControlPost, capturedOrder[0]);
    expect.soft(events).toEqual(['stdout:out-0']);
    expect(userMessages).toEqual([]);
    await deliver(subject.handle.ports.ipc, nativeControlPost, capturedOrder[1]);
    expect(userMessages).toEqual([]);
    expect.soft(events).toEqual(['stdout:out-0', 'stderr:err-1']);
    await deliver(subject.handle.ports.ipc, nativeControlPost, capturedOrder[2]);
    await closed;

    const dataEvents = events.filter((event) => !event.endsWith(':end'));
    expect(dataEvents).toEqual([
      'stdout:out-0',
      'stderr:err-1',
      'stdout:out-2',
      'exit:0/null',
      'close:0/null',
    ]);
    const exitIndex = events.indexOf('exit:0/null');
    const closeIndex = events.indexOf('close:0/null');
    expect(exitIndex).toBeGreaterThan(events.indexOf('stdout:out-2'));
    expect(events.indexOf('stdout:end')).toBeLessThan(closeIndex);
    expect(events.indexOf('stderr:end')).toBeLessThan(closeIndex);
    expect(closeIndex).toBe(events.length - 1);
    expect(subject.handle.exitCode).toBe(0);
    expect(userMessages).toEqual([]);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  it('abandons a poisoned raw-without-witness suffix and settles physical death finitely', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const events: string[] = [];
    subject.handle.stdout().on('data', (chunk: unknown) => {
      events.push(`stdout:${decodeOutputChunk(chunk)}`);
    });
    subject.handle.on('exit', (code, signal) => {
      events.push(`exit:${String(code)}/${String(signal)}`);
    });
    const closed = new Promise<void>((resolve) => {
      subject.handle.on('close', (code, signal) => {
        events.push(`close:${String(code)}/${String(signal)}`);
        resolve();
      });
    });
    const failedControl = {
      postMessage() {
        throw new Error('injected order witness post failure');
      },
    } as unknown as MessagePort;
    const writer = bindDesiredWorkerStdioOutput(
      subject.init.spec.stdio.stdout,
      subject.init.spec.outputState,
      'stdout',
      failedControl,
    );

    let writeFailure: Error | undefined;
    try {
      writer.write(new TextEncoder().encode('orphan'));
    } catch (error) {
      writeFailure = error instanceof Error ? error : new Error(String(error));
    }
    expect.soft(writeFailure?.message).toBe('injected order witness post failure');
    if (writeFailure === undefined) {
      subject.worker.fireError('ADR-0340 expected RED cleanup');
      await closed;
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(events).toEqual([]);

    subject.worker.fireError('worker died after torn output');

    expect(await closesWithin(closed)).toBe('closed');
    expect(events.some((event) => event.startsWith('stdout:'))).toBe(false);
    expect(events).toContain('exit:1/null');
    expect(events).toContain('close:1/null');
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
    expect(subject.worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('fails a malformed output frame loudly without claiming drain', async () => {
    const subject = spawnSubject(new BoundaryWorker());
    const observed = observeTerminal(subject.handle);
    subject.init.spec.stdio.stdout.postMessage({ malformed: true });

    await observed.closed;

    expect(observed.events).toEqual(['exit:1/null', 'close:1/null']);
    expect(subject.handle.exitCode).toBe(1);
    expect(subject.manager.get(subject.handle.pid)).toBeNull();
  });

  it.each(['stdout', 'ipc'] as const)(
    'turns %s-port messageerror into one loud terminal failure',
    async (port) => {
      const subject = spawnSubject(new BoundaryWorker());
      const observed = observeTerminal(subject.handle);
      const stdout: string[] = [];
      const stderr: string[] = [];
      const userMessages: unknown[] = [];
      subject.handle.stdout().on('data', (chunk) => stdout.push(decodeOutputChunk(chunk)));
      subject.handle.stderr().on('data', (chunk) => stderr.push(decodeOutputChunk(chunk)));
      subject.handle.on('message', (message) => userMessages.push(message));

      subject.handle.ports[port].dispatchEvent(
        new MessageEvent('messageerror', { data: 'injected deserialize failure' }),
      );

      const winner = await closesWithin(observed.closed);

      expect.soft(winner).toBe('closed');
      expect(observed.events).toEqual(['exit:1/null', 'close:1/null']);
      expect(stdout).toEqual([]);
      expect(stderr).toEqual([
        port === 'stdout'
          ? 'Worker stdio failed to deserialize a frame\n'
          : 'Worker process-control port failed to deserialize a frame\n',
      ]);
      expect(userMessages).toEqual([]);
      expect(subject.handle.exitCode).toBe(1);
      expect(subject.manager.get(subject.handle.pid)).toBeNull();
      expect(subject.worker.terminate).toHaveBeenCalledTimes(1);
    },
  );
});

describe('Worker ordered-output receiver fault matrix', () => {
  it.each(['non-record', 'missing order', 'extra field'] as const)(
    'rejects a malformed non-exact order witness: %s',
    (fault) => {
      const subject = orderedReceiverSubject();
      const trusted = trustedOrderFrame(subject.state, 'stdout', 0) as {
        readonly kind: 'control:stdio-order';
        readonly stream: 'stdout';
        readonly order: number;
        readonly attestation: string;
      };
      const frame =
        fault === 'non-record'
          ? new Uint8Array([1])
          : fault === 'missing order'
            ? {
                kind: trusted.kind,
                stream: trusted.stream,
                attestation: trusted.attestation,
              }
            : { ...trusted, extra: true };

      subject.receiver.acceptOrderFrame(frame);

      expectReceiverProtocolFailure(subject);
    },
  );

  it.each([
    ['kind', 'missing'],
    ['kind', 'wrong type'],
    ['kind', 'wrong value'],
    ['stream', 'missing'],
    ['stream', 'wrong type'],
    ['stream', 'wrong value'],
  ] as const)('rejects an order witness with %s %s', (field, fault) => {
    const subject = orderedReceiverSubject();
    const frame: Record<string, unknown> = {
      ...trustedOrderFrame(subject.state, 'stdout', 0),
    };
    if (fault === 'missing') {
      delete frame[field];
    } else if (fault === 'wrong type') {
      frame[field] = 41;
    } else {
      frame[field] = field === 'kind' ? 'control:not-stdio-order' : 'stdin';
    }

    subject.receiver.acceptOrderFrame(frame);

    expectReceiverProtocolFailure(subject);
  });

  it.each([
    ['wrong type', '0'],
    ['negative', -1],
    ['non-integer', 0.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['at total ceiling', TOTAL_CHUNK_CEILING],
    ['above total ceiling', TOTAL_CHUNK_CEILING + 1],
  ])('rejects a %s authenticated output order', (_label, order) => {
    const subject = orderedReceiverSubject();
    const frame = {
      kind: 'control:stdio-order',
      stream: 'stdout',
      order,
      attestation: workerOutputAttestation(subject.state),
    };

    subject.receiver.acceptOrderFrame(frame);

    expectReceiverProtocolFailure(subject);
  });

  it.each([
    ['missing', undefined],
    ['wrong', 'wrong-attestation'],
  ])('rejects %s order-witness provenance', (_label, attestation) => {
    const subject = orderedReceiverSubject();
    const frame =
      attestation === undefined
        ? { kind: 'control:stdio-order', stream: 'stdout', order: 0 }
        : { kind: 'control:stdio-order', stream: 'stdout', order: 0, attestation };

    subject.receiver.acceptOrderFrame(frame);

    expectReceiverProtocolFailure(subject);
  });

  it('rejects a wrong-type attestation even when string coercion yields the secret', () => {
    const subject = orderedReceiverSubject();
    const attestation = {
      toString: () => workerOutputAttestation(subject.state),
    };

    subject.receiver.acceptOrderFrame({
      kind: 'control:stdio-order',
      stream: 'stdout',
      order: 0,
      attestation,
    });

    expectReceiverProtocolFailure(subject);
  });

  it('accepts the exact witness produced by a trusted writer', async () => {
    const state = createWorkerOutputState();
    const subject = orderedReceiverSubject(state);
    const rawFrames: unknown[] = [];
    const orderFrames: unknown[] = [];
    const rawPort = {
      postMessage(frame: unknown) {
        rawFrames.push(frame);
      },
    } as unknown as MessagePort;
    const controlPort = {
      postMessage(frame: unknown) {
        orderFrames.push(frame);
      },
    } as unknown as MessagePort;
    const writer = bindDesiredWorkerStdioOutput(rawPort, state, 'stdout', controlPort);

    writer.write(new TextEncoder().encode('trusted'));
    expect(orderFrames).toHaveLength(1);
    const decoded = decodeIpcFrame(orderFrames[0]);
    expect(decoded).toStrictEqual(orderFrames[0]);
    subject.receiver.acceptOrderFrame(decoded);
    await deliverRawOutput(subject, 'stdout', rawFrames[0]);

    expect(subject.chunks).toEqual(['stdout:trusted']);
    expect(subject.errors).toEqual([]);
  });

  it.each([
    ['string', 'not-bytes'],
    ['record', { bytes: true }],
  ])('rejects raw output bytes with the wrong type: %s', async (_label, frame) => {
    const subject = orderedReceiverSubject();

    await deliverRawOutput(subject, 'stdout', frame);

    expectReceiverProtocolFailure(subject);
  });

  it('rejects a duplicate order while the original witness is buffered', () => {
    const subject = orderedReceiverSubject();
    const frame = trustedOrderFrame(subject.state, 'stdout', 0);

    subject.receiver.acceptOrderFrame(frame);
    expect(subject.errors).toEqual([]);
    subject.receiver.acceptOrderFrame(frame);

    expectReceiverProtocolFailure(subject);
  });

  it('rejects a stale order after its frame was emitted', async () => {
    const subject = orderedReceiverSubject();
    const frame = trustedOrderFrame(subject.state, 'stdout', 0);

    subject.receiver.acceptOrderFrame(frame);
    await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('emitted'));
    expect(subject.chunks).toEqual(['stdout:emitted']);
    subject.receiver.acceptOrderFrame(frame);

    expectReceiverProtocolFailure(subject, ['stdout:emitted']);
  });

  it('rejects a cross-stream collision on one buffered order', () => {
    const subject = orderedReceiverSubject();

    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));
    expect(subject.errors).toEqual([]);
    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stderr', 0));

    expectReceiverProtocolFailure(subject);
  });

  it('rejects an order witness gap', async () => {
    const subject = orderedReceiverSubject();

    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));
    await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('first'));
    expect(subject.chunks).toEqual(['stdout:first']);
    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 2));

    expectReceiverProtocolFailure(subject, ['stdout:first']);
  });

  it.each(['non-record', 'missing stream', 'extra field'] as const)(
    'rejects malformed terminal cut targets: %s',
    (fault) => {
      const subject = orderedReceiverSubject();
      const targets =
        fault === 'non-record'
          ? null
          : fault === 'missing stream'
            ? { stdout: 0 }
            : { stdout: 0, stderr: 0, extra: true };

      cutWithUnknownTargets(subject.receiver, targets);

      expectReceiverProtocolFailure(subject);
    },
  );

  it.each([
    ['stdout', 'wrong type', '0'],
    ['stdout', 'negative', -1],
    ['stdout', 'non-integer', 0.5],
    ['stdout', 'NaN', Number.NaN],
    ['stdout', 'Infinity', Number.POSITIVE_INFINITY],
    ['stdout', 'unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['stdout', 'above per-stream maximum', MAX_CHUNKS + 1],
    ['stderr', 'wrong type', '0'],
    ['stderr', 'negative', -1],
    ['stderr', 'non-integer', 0.5],
    ['stderr', 'NaN', Number.NaN],
    ['stderr', 'Infinity', Number.POSITIVE_INFINITY],
    ['stderr', 'unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['stderr', 'above per-stream maximum', MAX_CHUNKS + 1],
  ] as const)('rejects a %s cut target with a %s value', (stream, _fault, value) => {
    const subject = orderedReceiverSubject();
    const targets: Record<WorkerOutputName, unknown> = { stdout: 0, stderr: 0 };
    targets[stream] = value;

    cutWithUnknownTargets(subject.receiver, targets);

    expectReceiverProtocolFailure(subject);
  });

  it('rejects per-stream target mismatch even when the aggregate target matches', async () => {
    const subject = orderedReceiverSubject();

    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));
    await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('stdout'));
    expect(subject.chunks).toEqual(['stdout:stdout']);
    subject.receiver.cut({ stdout: 0, stderr: 1 });

    expectReceiverProtocolFailure(subject, ['stdout:stdout']);
  });

  it('rejects a raw/witness stream-count mismatch under an immutable target', async () => {
    const subject = orderedReceiverSubject();

    subject.receiver.cut({ stdout: 1, stderr: 0 });
    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));
    await deliverRawOutput(subject, 'stderr', new TextEncoder().encode('wrong-stream'));

    expectReceiverProtocolFailure(subject);
  });

  it('rejects a changed second terminal cut', () => {
    const subject = orderedReceiverSubject();

    subject.receiver.cut({ stdout: 1, stderr: 0 });
    expect(subject.errors).toEqual([]);
    subject.receiver.cut({ stdout: 0, stderr: 1 });

    expectReceiverProtocolFailure(subject);
  });

  it.each(['raw', 'witness'] as const)(
    'keeps normal cut pending without the matching %s evidence',
    async (missing) => {
      const subject = orderedReceiverSubject();

      if (missing === 'raw') {
        subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));
      } else {
        await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('unmatched'));
      }
      subject.receiver.cut({ stdout: 1, stderr: 0 });

      expect(subject.chunks).toEqual([]);
      expect(subject.drained.count).toBe(0);
      expect(subject.errors).toEqual([]);
    },
  );

  it.each(['raw', 'witness'] as const)(
    'rejects a pre-cut buffered %s count above the immutable target',
    async (buffered) => {
      const subject = orderedReceiverSubject();

      if (buffered === 'raw') {
        await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('first'));
        await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('second'));
      } else {
        subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));
        subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 1));
      }
      subject.receiver.cut({ stdout: 1, stderr: 0 });

      expectReceiverProtocolFailure(subject);
    },
  );

  it('rejects a raw output overrun after a completed zero-target cut', async () => {
    const subject = orderedReceiverSubject();

    subject.receiver.cut({ stdout: 0, stderr: 0 });
    expect(subject.drained.count).toBe(1);
    await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('overrun'));

    expect(subject.chunks).toEqual([]);
    expect(subject.drained.count).toBe(1);
    expect(subject.errors).toHaveLength(1);
    expect(subject.errors[0]).toBeInstanceOf(Error);
  });

  it('rejects an authenticated witness overrun after a completed zero-target cut', () => {
    const subject = orderedReceiverSubject();

    subject.receiver.cut({ stdout: 0, stderr: 0 });
    expect(subject.drained.count).toBe(1);
    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));

    expect(subject.chunks).toEqual([]);
    expect(subject.drained.count).toBe(1);
    expect(subject.errors).toHaveLength(1);
    expect(subject.errors[0]).toBeInstanceOf(Error);
  });

  it('abandons a buffered suffix without drain or error and ignores a later gap fill', async () => {
    const subject = orderedReceiverSubject();

    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 0));
    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stderr', 1));
    subject.receiver.acceptOrderFrame(trustedOrderFrame(subject.state, 'stdout', 2));
    await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('prefix'));
    await deliverRawOutput(subject, 'stdout', new TextEncoder().encode('buffered-suffix'));
    expect(subject.chunks).toEqual(['stdout:prefix']);

    subject.receiver.abandon();
    const lateDelivery = new Promise<void>((resolve) => {
      subject.stderr.port1.addEventListener('message', () => resolve(), { once: true });
    });
    subject.stderr.port2.postMessage(new TextEncoder().encode('late-gap-fill'));
    await Promise.race([
      lateDelivery,
      new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      }),
    ]);

    expect(subject.chunks).toEqual(['stdout:prefix']);
    expect(subject.drained.count).toBe(0);
    expect(subject.errors).toEqual([]);
  });

  // #649: the child's control seal, the drain's last condition when the cut records it.
  it('drains a control-sealed cut only at the attested seal', () => {
    const subject = orderedReceiverSubject();
    subject.receiver.cut({ stdout: 0, stderr: 0, controlSealed: true });
    expect(subject.drained.count).toBe(0);

    subject.receiver.acceptControlSeal({
      kind: 'control:sealed',
      attestation: workerOutputAttestation(subject.state),
    });

    expect(subject.drained.count).toBe(1);
    expect(subject.errors).toEqual([]);
  });

  it('rejects a control seal of another state, and a second one', () => {
    const forged = orderedReceiverSubject();
    forged.receiver.cut({ stdout: 0, stderr: 0, controlSealed: true });
    forged.receiver.acceptControlSeal({
      kind: 'control:sealed',
      attestation: workerOutputAttestation(createWorkerOutputState()),
    });
    expectReceiverProtocolFailure(forged, []);

    const twice = orderedReceiverSubject();
    const seal = { kind: 'control:sealed', attestation: workerOutputAttestation(twice.state) };
    twice.receiver.acceptControlSeal(seal);
    twice.receiver.acceptControlSeal(seal);
    expect(twice.errors).toHaveLength(1);
  });

  it('records a control seal once posted, none on a port the child closed', () => {
    const open = new MessageChannel();
    const sealed = createWorkerOutputState();
    sealWorkerControl(sealed, open.port2);
    expect(cutWorkerOutput(sealed)).toEqual({ stdout: 0, stderr: 0, controlSealed: true });

    const closed = new MessageChannel();
    const unsealed = createWorkerOutputState();
    watchWorkerControlClose(closed.port2);
    closed.port2.close();
    sealWorkerControl(unsealed, closed.port2);
    expect(cutWorkerOutput(unsealed)).toEqual({ stdout: 0, stderr: 0 });
    open.port1.close();
  });
});
