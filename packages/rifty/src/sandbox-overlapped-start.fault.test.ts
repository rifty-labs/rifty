/**
 * The no-COI opening starts the toolchain Worker while the Service Worker still registers. What
 * the embedder sees is what the one-after-the-other start gave: both outcomes are known when the
 * opening settles, a registration failure is logged before a toolchain one rejects.
 * `Worker` and the registration are the browser boundary; everything between them is the product.
 */
import {
  SANDBOX_TOOLCHAIN_PROTOCOL,
  type ToolchainWorkerMessage,
} from '@riftydev/runtime-js/internal';
import { ServiceWorkerRegistrationTimeoutError } from '@riftydev/service-worker';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type SandboxDeps, createSandbox } from './index.ts';

class BoundaryWorker {
  static instances: BoundaryWorker[] = [];
  readonly listeners: Record<string, ((event: unknown) => void)[]> = { message: [], error: [] };
  readonly sent: { type: string }[] = [];
  terminated = 0;
  constructor() {
    BoundaryWorker.instances.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners[type]?.push(listener);
  }
  postMessage(message: { type: string }): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated += 1;
  }
  emit(data: ToolchainWorkerMessage): void {
    for (const listener of this.listeners.message ?? []) listener({ data });
  }
  ready(): void {
    this.emit({ type: 'ready' });
    this.emit({
      type: 'toolchain-ready',
      protocol: SANDBOX_TOOLCHAIN_PROTOCOL,
      vfsBackend: 'memory',
      capabilities: ['child-process'],
    });
  }
  crash(message: string): void {
    for (const listener of this.listeners.error ?? []) listener({ message, preventDefault() {} });
  }
}

beforeEach(() => {
  BoundaryWorker.instances = [];
  vi.stubGlobal('Worker', BoundaryWorker);
});
afterEach(() => vi.unstubAllGlobals());

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** An opening with its registration held, and the order in which its outcomes became visible. */
function open(options: { skipServiceWorker?: boolean } = {}, workerUrl = '/toolchain-worker.js') {
  const seen: string[] = [];
  const registration = deferred();
  const registerSw = vi.fn<NonNullable<SandboxDeps['registerSw']>>(() => {
    seen.push('register');
    return registration.promise;
  });
  const opening = createSandbox(
    {
      requireCrossOriginIsolation: false,
      toolchain: { workerUrl },
      ...options,
    },
    { registerSw, logger: { warn: (line: string) => seen.push(line), error: () => {} } },
  );
  opening.then(
    () => seen.push('resolved'),
    (error: Error) => seen.push(`rejected: ${error.message}`),
  );
  const settled = () => vi.waitFor(() => expect(seen.at(-1)).toMatch(/^(resolved|rejected)/));
  return { opening, registration, registerSw, seen, settled };
}

// Every boundary here answers in the same realm: one loop turn runs all that can follow.
const idle = () => new Promise((resolve) => setImmediate(resolve));
const worker = () => {
  const [only, ...rest] = BoundaryWorker.instances;
  expect(rest).toEqual([]);
  if (only === undefined) throw new Error('the toolchain Worker has not started');
  return only;
};

it('starts the Worker while registration is pending and opens after both', async () => {
  const { opening, registration, seen } = open();
  expect(seen).toEqual(['register']);
  worker().ready();
  await idle();
  expect(seen).toEqual(['register']);
  registration.resolve();
  const sandbox = await opening;
  expect(sandbox.swError).toBeUndefined();
  expect(sandbox.runtime.isReady()).toBe(true);
  sandbox.dispose();
  expect(worker().terminated).toBe(1);
});

it('a registration that fails after the Worker is ready degrades as before', async () => {
  const { opening, registration, seen } = open();
  worker().ready();
  await idle();
  registration.reject(new Error('no SW'));
  const sandbox = await opening;
  expect(sandbox.swError).toBe('no SW');
  expect(seen).toEqual([
    'register',
    '[rifty] service worker registration failed: no SW',
    'resolved',
  ]);
  expect(
    sandbox.capabilityReport.features.find(({ feature }) => feature === 'child_process.spawn'),
  ).toMatchObject({
    status: 'throwing',
    error: { feature: 'child_process.spawn.service-worker' },
  });
  expect(worker().sent.map(({ type }) => type)).not.toContain('no-coi-child-fs-connect');
  sandbox.dispose();
});

it('a Worker that fails first still rejects after the registration outcome, with its own error', async () => {
  const { registration, seen, settled } = open();
  worker().crash('boom');
  await idle();
  expect(worker().terminated).toBe(1);
  expect(seen.filter((line) => line.startsWith('rejected'))).toEqual([]);
  registration.reject(new Error('no SW'));
  await settled();
  // The Worker's own log line comes when it crashes; the opening's error still comes last.
  expect(seen).toEqual([
    'register',
    expect.stringContaining('[worker error] boom'),
    '[rifty] service worker registration failed: no SW',
    expect.stringContaining('toolchain Worker crashed during handshake: boom'),
  ]);
});

it.each([
  ['crashes', (worker: BoundaryWorker) => worker.crash('boom')],
  [
    'closes',
    (worker: BoundaryWorker) => worker.emit({ type: 'toolchain-terminal', reason: 'closed' }),
  ],
])('a ready Worker that %s before the registration settles rejects the opening', async (_, die) => {
  const { registration, seen, settled } = open();
  worker().ready();
  await idle();
  die(worker());
  registration.resolve();
  await settled();
  expect(seen.at(-1)).toBe('rejected: toolchain Worker stopped while the sandbox opened');
  expect(worker().terminated).toBe(1);
});

it('a blob: Worker waits for the registration: Firefox gives it no Service Worker later', async () => {
  const { opening, registration } = open({}, 'blob:http://localhost/1');
  await idle();
  expect(BoundaryWorker.instances).toEqual([]);
  registration.resolve();
  await idle();
  worker().ready();
  (await opening).dispose();
});

it('a Worker the browser refuses to construct rejects after the registration outcome', async () => {
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        throw new Error('refused');
      }
    },
  );
  const { registration, registerSw, seen, settled } = open();
  await idle();
  expect(registerSw).toHaveBeenCalledOnce();
  expect(seen).toEqual(['register']);
  registration.resolve();
  await settled();
  expect(seen).toEqual(['register', 'rejected: refused']);
});

it('without a Service Worker nothing is registered and the Worker alone decides', async () => {
  const { opening, registerSw, seen } = open({ skipServiceWorker: true });
  await idle();
  worker().ready();
  const sandbox = await opening;
  expect(registerSw).not.toHaveBeenCalled();
  expect(seen).toEqual(['resolved']);
  sandbox.dispose();
});

it('generic mode keeps starting its Worker after the registration', async () => {
  const registration = deferred();
  const opening = createSandbox(
    { requireCrossOriginIsolation: false, workerUrl: '/worker.js' },
    { initVfs: async () => 'memory', registerSw: () => registration.promise },
  );
  await idle();
  expect(BoundaryWorker.instances).toEqual([]);
  registration.resolve();
  const sandbox = await opening;
  expect(BoundaryWorker.instances).toHaveLength(1);
  sandbox.dispose();
});

it('[fault: observable-order] a registration slower than the whole startup deadline: the Worker keeps the part of it readiness left', async () => {
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const { opening, registration } = open();
    now = 1_000;
    worker().ready();
    await idle();
    now = 30_000;
    registration.reject(new Error('no SW'));
    const sandbox = await opening;
    expect(worker().sent).toContainEqual({ type: 'toolchain-program', withinMs: 9_000 });
    sandbox.dispose();
  } finally {
    clock.mockRestore();
  }
});

it('[fault: silent-peer] a registration that did not answer in time and then fails: nothing is left unhandled, the reason stays', async () => {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  try {
    let fail!: (error: Error) => void;
    const late = new Promise<ServiceWorkerRegistration>((_, reject) => {
      fail = reject;
    });
    const { opening, registration } = open();
    worker().ready();
    registration.reject(new ServiceWorkerRegistrationTimeoutError('/sw.js did not answer', late));
    const sandbox = await opening;
    const swError =
      '/sw.js did not answer: no preview and no child processes until it does; children then need a restart()';
    expect(sandbox.swError).toBe(swError);
    fail(new Error('503'));
    await idle();
    await idle();
    expect(unhandled).not.toHaveBeenCalled();
    expect(sandbox.swError).toBe(swError);
    sandbox.dispose();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});
