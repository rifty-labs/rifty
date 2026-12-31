/// <reference lib="webworker" />

const getFile = FileSystemFileHandle.prototype.getFile;
FileSystemFileHandle.prototype.getFile = function (...args) {
  if (this.name === 'HEAD') {
    return Promise.reject(new DOMException('native preload failure', 'NotReadableError'));
  }
  return Reflect.apply(getFile, this, args);
};
await import('@riftydev/workbench/no-coi-toolchain-worker');
