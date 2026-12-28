/// <reference lib="webworker" />
declare const self: DedicatedWorkerGlobalScope;
// Taken before the program's names are set (ADR-0703).
const post = self.postMessage.bind(self);

const params = new URL(import.meta.url).searchParams;
const delay = Number(params.get('delay') ?? 0);
const nativeGetFile = FileSystemFileHandle.prototype.getFile;
FileSystemFileHandle.prototype.getFile = async function (...args) {
  if (this.name === 'HEAD') {
    post({ type: 'preload-entered' });
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (params.has('close')) self.close();
  }
  return Reflect.apply(nativeGetFile, this, args);
};
await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
