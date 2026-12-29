/// <reference lib="webworker" />
// A browser before Chromium 121, Firefox or WebKit: no `readwrite-unsafe` handle, so a child's answers
// come through the Service Worker (ADR-0737 §6).
Reflect.deleteProperty(FileSystemSyncAccessHandle.prototype, 'mode');

await import('../../../packages/workbench/src/workers/no-coi-toolchain-worker.ts');
