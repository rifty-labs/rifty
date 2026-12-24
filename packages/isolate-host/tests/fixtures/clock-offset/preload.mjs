// Preload (`--import`) supplying a controllable Date.now() offset before any module captures
// `Date.now` at load (AGENTS.md §Fidelity: OS boundary seam for sandbox-faults.test.ts).
const realNow = Date.now;
globalThis.__riftyClockAhead = 0;
Date.now = () => realNow() + Number(globalThis.__riftyClockAhead || 0);
