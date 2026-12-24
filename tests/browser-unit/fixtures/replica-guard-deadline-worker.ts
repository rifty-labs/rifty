/// <reference lib="webworker" />
import { installWorkbenchOwnerStorageAuthority } from '../../../packages/workbench/src/workers/workbench-owner-storage.ts';

declare const self: DedicatedWorkerGlobalScope;
const DEADLINE_MS = 40;
let release!: () => void;
/** `String(AggregateError)` drops what failed. */
const describe = (error: unknown): string =>
  error instanceof AggregateError
    ? `${String(error)} [${error.errors.map(describe).join('; ')}]`
    : String(error);
interface Input {
  readonly namespace: string;
  /** `held`: the deadline is delivered only once the native handle is open. `real`: untouched. */
  readonly clock: 'real' | 'held';
  readonly release?: boolean;
}
const rootCause = (error: unknown): string =>
  error instanceof Error && error.cause ? rootCause(error.cause) : String(error);
async function run({ namespace, clock }: Input) {
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opened!: () => void;
  const nativeOpen = new Promise<void>((resolve) => {
    opened = resolve;
  });
  let opening: Promise<FileSystemSyncAccessHandle> | undefined;
  let closed = false;
  const create = FileSystemFileHandle.prototype.createSyncAccessHandle;
  FileSystemFileHandle.prototype.createSyncAccessHandle = async function () {
    opening = create.call(this);
    const handle = await opening;
    opened();
    await held;
    return new Proxy(handle, {
      get(target, key) {
        if (key === 'close')
          return () => {
            target.close();
            closed = true;
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };
  const { now } = performance;
  const arm = self.setTimeout;
  let deadlineArmed = false;
  // OPFS slower than the deadline would end the acquisition before there is a late handle.
  const deliver = (fire: () => void) =>
    clock === 'held' ? () => void nativeOpen.then(fire) : fire;
  self.setTimeout = ((fire: () => void, ms?: number) => {
    if (ms !== DEADLINE_MS) return arm(fire, ms);
    deadlineArmed = true;
    return arm(deliver(fire), ms);
  }) as typeof self.setTimeout;
  if (clock === 'held') {
    const start = performance.now();
    performance.now = () => start;
  }
  try {
    await installWorkbenchOwnerStorageAuthority('preferred', {
      namespace,
      ioReportTimeoutMs: DEADLINE_MS,
    });
    throw new Error('Acquisition deadline became a successful owner');
  } catch (error) {
    self.postMessage({
      phase: 'reported',
      name: error instanceof Error ? error.name : '',
      cause: rootCause(error),
      deadlineArmed,
      ...(clock === 'held' ? { lateHandle: opening !== undefined } : {}),
    });
  } finally {
    performance.now = now;
    self.setTimeout = arm;
  }
  await held;
  await opening;
  // The refused acquisition closes the handle as it receives it, within this turn.
  await new Promise((resolve) => setTimeout(resolve));
  if (opening && !closed) throw new Error('The refused acquisition left its late handle open');
  FileSystemFileHandle.prototype.createSyncAccessHandle = create;
  // No deadline here: a short one would judge the owner's real writes, not the guard.
  const authority = await installWorkbenchOwnerStorageAuthority('required', { namespace });
  self.postMessage({ phase: 'reacquired', storage: authority.snapshot });
}
self.onmessage = ({ data }: MessageEvent<Input>) => {
  if (data.release) {
    release();
    return;
  }
  void run(data).catch((error: unknown) => self.postMessage({ error: describe(error) }));
};
