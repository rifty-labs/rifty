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
async function run(namespace: string) {
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opened!: () => void;
  const nativeOpen = new Promise<void>((resolve) => {
    opened = resolve;
  });
  let closed = false;
  const create = FileSystemFileHandle.prototype.createSyncAccessHandle;
  FileSystemFileHandle.prototype.createSyncAccessHandle = async function () {
    const handle = await create.call(this);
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
  // The clock stands until the native handle is open: OPFS slower than the deadline would end the
  // acquisition before there is a late handle to close.
  const { now } = performance;
  const start = now.call(performance);
  performance.now = () => start;
  const arm = self.setTimeout;
  self.setTimeout = ((fire: () => void, ms?: number) =>
    arm(
      ms === DEADLINE_MS ? () => void nativeOpen.then(fire) : fire,
      ms,
    )) as typeof self.setTimeout;
  void nativeOpen.then(() => {
    performance.now = now;
    self.setTimeout = arm;
  });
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
      message: String(error),
    });
  }
  await held;
  // The refused acquisition closes the handle as it receives it, within this turn.
  await new Promise((resolve) => setTimeout(resolve));
  if (!closed) throw new Error('The refused acquisition left its late handle open');
  FileSystemFileHandle.prototype.createSyncAccessHandle = create;
  // No deadline here: a short one would judge the owner's real writes, not the guard.
  const authority = await installWorkbenchOwnerStorageAuthority('required', { namespace });
  self.postMessage({ phase: 'reacquired', storage: authority.snapshot });
}
self.onmessage = ({ data }: MessageEvent<{ namespace: string; release?: boolean }>) => {
  if (data.release) {
    release();
    return;
  }
  void run(data.namespace).catch((error: unknown) => self.postMessage({ error: describe(error) }));
};
