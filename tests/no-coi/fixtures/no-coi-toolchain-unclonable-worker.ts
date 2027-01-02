/// <reference lib="webworker" />

// The browser refuses to clone a program's files for the page, as it does a tree too large for its memory.
const post = self.postMessage.bind(self);
self.postMessage = ((message: { activationState?: unknown }, transfer?: Transferable[]) => {
  if (message?.activationState !== undefined)
    throw new DOMException('Data cannot be cloned, out of memory.', 'DataCloneError');
  post(message, transfer ?? []);
}) as typeof self.postMessage;

await import('@riftydev/workbench/no-coi-toolchain-worker');
