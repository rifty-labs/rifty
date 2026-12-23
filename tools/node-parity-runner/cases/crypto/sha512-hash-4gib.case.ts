import type { ParityCase } from '../../src/types.ts';

/**
 * One `crypto.hash` over a single view past 2^32 bytes (a per-call block count from `>>> 7`
 * wrapped it to 0 and hung). Only `crypto.hash`: Node's `Hash#update` refuses ≥ 2^31 B
 * (`ERR_OUT_OF_RANGE`; rifty hashes it, `backlog/runtime-js/crypto-sync-subset-expansion`).
 * Not in the isolate test: 4 GiB per run. Untouched pages stay unbacked (RSS ~0.1 GB).
 */
const c: ParityCase = {
  // Sync, no handle: the drain cap is never read. The oracle spawns after rifty's ~14 s hash
  // (`runInNode` awaits fs first), so its 30 s timer covers Node's ~7 s only (2026-12-23).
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
