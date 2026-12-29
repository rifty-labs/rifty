/// <reference lib="webworker" />

Object.defineProperty(navigator.storage, 'getDirectory', {
  configurable: true,
  value: () => Promise.reject(new DOMException('forced memory backend', 'NotAllowedError')),
});

await import('@riftydev/workbench/no-coi-toolchain-worker');
