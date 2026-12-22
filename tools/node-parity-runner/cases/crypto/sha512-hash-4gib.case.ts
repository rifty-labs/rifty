import type { ParityCase } from '../../src/types.ts';

/**
 * One `crypto.hash` over a single view past 2^32 bytes (a per-call block count from `>>> 7`
 * wrapped it to 0 and hung). Only `crypto.hash`: Node's `Hash#update` refuses ≥ 2^31 B
 * (`ERR_OUT_OF_RANGE`; rifty hashes it, `backlog/runtime-js/crypto-sync-subset-expansion`).
 * Not in the isolate test: 4 GiB per run. Untouched pages stay unbacked (RSS ~0.1 GB).
 */
const c: ParityCase = {
  // Drain runs from launch: the hash alone takes ~14 s here (Node ~6.5 s), 2026-12-23, i5-13600KF.
  drainCapMs: 60_000,
  code: `
    const crypto = require('node:crypto');
    const n = 2 ** 32 + 200;
    const b = new Uint8Array(n);
    b[3] = 1;
    b[n - 1] = 2;
    console.log(crypto.hash('sha512', b.subarray(3)));
  `,
};

export default c;
