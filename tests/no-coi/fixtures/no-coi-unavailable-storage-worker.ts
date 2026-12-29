/// <reference lib="webworker" />
Reflect.deleteProperty(FileSystemFileHandle.prototype, 'createSyncAccessHandle');
await import('@riftydev/workbench/no-coi-toolchain-worker');
