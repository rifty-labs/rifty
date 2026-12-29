import { cpuWaits } from './util/cpu-time.ts';

// A program's fake clock may stand still.
const now = /* @__PURE__ */ performance.now.bind(performance);

/**
 * Block this thread for `ms`. A Worker with `SharedArrayBuffer` sleeps; elsewhere (a page, a
 * thread that may not wait) nothing can block without running, so it spins on the clock.
 */
export function sleepSync(ms: number): void {
  cpuWaits(false, () => block(ms));
}

function block(ms: number): void {
  const until = now() + ms;
  if (typeof SharedArrayBuffer === 'function') {
    try {
      const cell = new Int32Array(new SharedArrayBuffer(4));
      for (let left = ms; left > 0; left = until - now()) Atomics.wait(cell, 0, 0, left);
      return;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error; // `Atomics.wait cannot be called in this context`
    }
  }
  while (now() < until);
}
