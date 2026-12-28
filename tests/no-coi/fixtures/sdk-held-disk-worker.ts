/// <reference lib="webworker" />
/** The toolchain Worker on a disk whose files open late: from `hold` to `release` on `disk:<name>`. */
declare const self: DedicatedWorkerGlobalScope;
const disk = new BroadcastChannel(`disk:${new URL(import.meta.url).searchParams.get('disk')}`);
let ready: Promise<void> | undefined;
let release = (): void => {};
disk.onmessage = ({ data }) => {
  if (data === 'release') release();
  if (data !== 'hold') return;
  ready = new Promise((resolve) => {
    release = resolve;
  });
  disk.postMessage('held');
};
const files = FileSystemFileHandle.prototype;
const nativeSync = files.createSyncAccessHandle;
files.createSyncAccessHandle = async function (...args) {
  await ready;
  return Reflect.apply(nativeSync, this, args);
};
const nativeWritable = files.createWritable;
files.createWritable = async function (...args) {
  await ready;
  return Reflect.apply(nativeWritable, this, args);
};
await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
