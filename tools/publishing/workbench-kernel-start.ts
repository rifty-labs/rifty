/// <reference lib="webworker" />

// The kernel comes through `import()`: Chromium keeps compiled code for that, and compiles a
// module Worker's static imports again at every start. Nothing may be imported statically here.
// `init` is posted at spawn: keep what comes before the kernel listens, then pass it on in order.
const early: Event[] = [];
const keep = (event: Event): void => {
  early.push(event);
};
addEventListener('message', keep);
// Awaited at the top level: a load that fails reaches the parent as the Worker's `error`.
// The kernel's graph has no top-level await, so no message can reach both listeners.
await import('./workbench-kernel-asset.ts');
removeEventListener('message', keep);
for (const event of early.splice(0)) dispatchEvent(event);

export {};
