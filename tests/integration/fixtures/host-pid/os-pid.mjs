// OS-boundary seam (AGENTS.md §Fidelity, OS readings): the host's `process.pid` reads
// RIFTY_OS_PID; the rifty code reading it runs as shipped.
Object.defineProperty(process, 'pid', {
  value: Number(process.env.RIFTY_OS_PID),
  enumerable: true,
  configurable: true,
});
