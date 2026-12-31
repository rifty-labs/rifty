import type { FsResult } from '@riftydev/runtime-js';
// The stop over the shipped replica store; only the native OPFS handles are supplied (ADR-0697).
import { hasIoRequest, untilNoIoRequest as untilQuiet } from '@riftydev/runtime-js/internal';
import type { FsSync } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { expect, it, vi } from 'vitest';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createNoCoiInstallContext } from './no-coi-install-context.ts';

it('in its turn only fs answers reach the page and the servers end; past the turn with no call in flight the store is sealed, then the guest dies, also one that installs later', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const batches: string[][] = [];
  const root = nativeReplica(async (step) => {
    if (step === 'segment.write') await held;
  }, batches);
  const { fsSync } = await installOpfsFs(root, { layout: 'replica' });
  fsSync.mkdirSync('/a', { recursive: true });
  fsSync.writeFileSync('/a/pending.txt', new Uint8Array([1]));
  const posted: string[] = [];
  vi.stubGlobal('self', { postMessage: (message: { type: string }) => posted.push(message.type) });
  const { ownGuest, stopOwner } = await import('./no-coi-owner-stop.ts');
  const steps: string[] = [];
  // Its death's own last write: the store is sealed ahead of it.
  const dying: unknown[] = [];
  ownGuest({
    stopServing: () => steps.push('serving ends'),
    untilQuiet,
    isQuiet: () => !hasIoRequest(),
    stopGuest: () => {
      steps.push('dies');
      try {
        fsSync.writeFileSync('/a/dying.txt', new Uint8Array([3]));
      } catch (error) {
        dying.push((error as { code?: unknown }).code);
      }
    },
  });

  // The store the owner passes: its install composition's over the realm's.
  const death = stopOwner(createNoCoiInstallContext().applicationFs, 1000);
  expect(steps).toEqual(['serving ends']);
  for (const type of ['toolchain-result', 'stdout', 'toolchain-terminal', 'fs-result'])
    self.postMessage({ type });
  expect(posted).toEqual(['fs-result']);
  // Alive within the turn: what it writes lands.
  fsSync.writeFileSync('/a/turn.txt', new Uint8Array([4]));
  await death;
  expect(steps).toEqual(['serving ends', 'dies']);
  expect(dying).toEqual(['EPERM']);
  expect(() => fsSync.writeFileSync('/a/late.txt', new Uint8Array([2]))).toThrow(
    expect.objectContaining({ code: 'EPERM' }),
  );
  const flushing = fsSync.flush();
  release();
  expect((await flushing).total).toBe(0);
  expect(batches.flat()).toEqual(expect.arrayContaining(['/a/pending.txt', '/a/turn.txt']));
  expect(batches.flat()).not.toContain('/a/late.txt');
  expect(batches.flat()).not.toContain('/a/dying.txt');
  // A program that installs after the death dies as it installs.
  ownGuest({
    stopServing: () => steps.push('later serving'),
    untilQuiet,
    isQuiet: () => !hasIoRequest(),
    stopGuest: () => steps.push('later'),
  });
  expect(steps).toEqual(['serving ends', 'dies', 'later']);
  vi.unstubAllGlobals();
});

it('a stop ahead of the program seals the store all the same; one that installs in the wait serves nothing and dies with it', async () => {
  vi.resetModules();
  const { installOpfsFs: install } = await import('@riftydev/vfs/internal/opfs');
  const batches: string[][] = [];
  const { fsSync } = await install(
    nativeReplica(async () => {}, batches),
    { layout: 'replica' },
  );
  vi.stubGlobal('self', { postMessage: () => {} });
  const { ownGuest, stopOwner } = await import('./no-coi-owner-stop.ts');
  const { createNoCoiInstallContext: compose } = await import('./no-coi-install-context.ts');
  const death = stopOwner(compose().applicationFs, 1000);
  const steps: string[] = [];
  ownGuest({
    stopServing: () => steps.push('serving ends'),
    untilQuiet,
    isQuiet: () => !hasIoRequest(),
    stopGuest: () => steps.push('dies'),
  });
  expect(steps).toEqual(['serving ends']);
  await death;
  expect(steps).toEqual(['serving ends', 'dies']);
  expect(() => fsSync.writeFileSync('/early.txt', new Uint8Array([1]))).toThrow(
    expect.objectContaining({ code: 'EPERM' }),
  );
  await fsSync.flush();
  expect(batches.flat()).not.toContain('/early.txt');
  vi.unstubAllGlobals();
});

/** `packages/rifty` `sandbox-restart.ts`, which sends it: the layer above. */
const RESTART_LIVENESS_TIMEOUT_MS = 1_000;

it.each([
  ['at its bound, from the stop: sealed, dead, and the stop says so', false],
  ['whose last call ended as the bound came: sealed, dead, nothing cut', true],
])('a program that never paused till then is ended %s', async (_, quiet) => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('self', { postMessage: () => {} });
  try {
    const { ownGuest, stopOwner } = await import('./no-coi-owner-stop.ts');
    const steps: string[] = [];
    ownGuest({
      stopServing: () => {},
      untilQuiet: () => new Promise(() => {}),
      isQuiet: () => quiet,
      stopGuest: () => steps.push('dies'),
    });
    const store = { closeAll: () => steps.push('sealed') } as unknown as FsSync;
    const death = stopOwner(store, RESTART_LIVENESS_TIMEOUT_MS);
    death.catch((error: Error) => steps.push(error.message));
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS - 1);
    expect(steps).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(steps).toEqual([
      'sealed',
      'dies',
      ...(quiet ? [] : ['the program was ended with calls in flight']),
    ]);
    // Asked again (a disposal over a restart): the same death, nothing done twice.
    const told = [...steps];
    expect(stopOwner(store, RESTART_LIVENESS_TIMEOUT_MS)).toBe(death);
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS);
    expect(steps).toEqual(told);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['lands: the lock is freed and the Worker ends with its answer', true],
  ['never settles: no `ended`, the lock stays, the Worker runs on for the page to end', false],
])('past the bound a disk write under way %s', async (_, lands) => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const closed = vi.fn();
  const freed = vi.fn();
  const answers: { ok: boolean; ended: unknown; error: unknown }[] = [];
  let hear!: (event: { data: unknown }) => Promise<void>;
  vi.stubGlobal('close', closed);
  vi.stubGlobal('self', {
    name: '',
    postMessage: ({ type, result, ended }: { type: string; result: FsResult; ended?: true }) => {
      if (type === 'fs-result')
        answers.push({ ok: result.ok, ended, error: result.ok ? undefined : result.error.message });
    },
    addEventListener: (_: string, listener: typeof hear) => {
      hear = listener;
    },
  });
  let held = false;
  const writing = vi.fn();
  let land!: () => void;
  const root = nativeReplica((step) => {
    if (!held || step !== 'segment.write') return;
    writing();
    return new Promise<void>((resolve) => {
      land = resolve;
    });
  });
  // The store's digests take host turns, not the supplied clock's.
  const until = async (seen: () => boolean) => {
    while (!seen()) {
      await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  vi.spyOn(FileSystemFileHandle.prototype, 'createSyncAccessHandle').mockResolvedValue({
    close: freed,
  } as never);
  try {
    const { ownGuest, stopOwner } = await import('./no-coi-owner-stop.ts');
    const { bootRuntimeWorker } = await import('@riftydev/runtime-js/internal/runtime-worker-boot');
    const { installOpfsFs: install } = await import('@riftydev/vfs/internal/opfs');
    const { syncMirror, syncStore } = await import('@riftydev/vfs/internal');
    const opfs = {
      isSupported: () => true,
      acquireRoot: async () => root,
      install: () => install(root, { layout: 'replica' }),
    } as never;
    const booted = bootRuntimeWorker(
      { load: () => Promise.reject(new Error('no program')) },
      opfs,
      undefined,
      (within) => stopOwner(syncStore(), within),
    );
    let up = false;
    void booted.backend.then(() => {
      up = true;
    });
    await until(() => up);
    expect(await booted.backend).toBe('opfs');
    const dies = vi.fn();
    ownGuest({
      stopServing: () => {},
      untilQuiet: () => new Promise(() => {}),
      isQuiet: () => false,
      stopGuest: dies,
    });
    const settled = syncStore() as FsSync & { flush(): Promise<unknown> };
    let rest = false;
    void settled.flush().then(() => {
      rest = true;
    });
    await vi.advanceTimersByTimeAsync(200);
    await until(() => rest);
    held = true;
    syncMirror().writeFileSync('/tmp/a.txt', new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(200); // the store's spacing (ADR-0643)
    await until(() => writing.mock.calls.length > 0);
    const ask = (request: object) => void hear({ data: { type: 'fs', request } });
    ask({ id: 1, op: 'stop', within: RESTART_LIVENESS_TIMEOUT_MS });
    ask({ id: 2, op: 'flush', last: true });
    await until(() => answers.length === 1);
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS);
    expect(dies).toHaveBeenCalledTimes(1);
    expect(answers).toEqual([{ ok: true, ended: undefined, error: undefined }]);
    held = false;
    if (lands) land();
    // Else the store reports it failed 30 s after its start (ADR-0358), still under way.
    await vi.advanceTimersByTimeAsync(lands ? 0 : 30_000);
    await until(() => answers.length === 2);
    expect(answers.slice(1)).toEqual([
      {
        ok: false,
        ended: lands || undefined,
        error: 'the program was ended with calls in flight',
      },
    ]);
    expect(freed).toHaveBeenCalledTimes(lands ? 1 : 0);
    expect(closed).toHaveBeenCalledTimes(lands ? 1 : 0);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
