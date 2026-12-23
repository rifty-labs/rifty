/// <reference lib="webworker" />
declare const self: DedicatedWorkerGlobalScope;
// Bound at load: the realm's guest runs without them (ADR-0634).
const postMessage = self.postMessage.bind(self);

const params = new URL(import.meta.url).searchParams;
const delay = Number(params.get('delay') ?? 0);
const nativeGetFile = FileSystemFileHandle.prototype.getFile;
FileSystemFileHandle.prototype.getFile = async function (...args) {
  if (this.name === 'HEAD') {
    postMessage({ type: 'preload-entered' });
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (params.has('close')) close();
  }
  return Reflect.apply(nativeGetFile, this, args);
};
await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
