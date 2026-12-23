import type { ParityCase } from '../../src/types.ts';

/**
 * sha512/sha384 streaming = Node: every two-way split of a 400-byte message, three-way splits
 * around block edges, `copy()` at every third offset, chunks around 63488 B (one block call's
 * input), multi-MiB, inputs over a `SharedArrayBuffer` and with offsets, hash objects interleaving
 * their updates, a hash finished in a later turn, messages of 2^32 bits and more, HMAC over the
 * same. One view of 2^32 bytes and more: `sha512-hash-4gib`.
 */
const c: ParityCase = {
  // Drain runs from launch: 2^32 bits of hashing alone take ~1.5 s per message.
  drainCapMs: 20_000,
  code: `
    const crypto = require('node:crypto');
    const pattern = (n, s) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + s) & 0xff; return b; };
    const p = pattern(400, 7);
    const big = pattern(5 * 1024 * 1024 + 77, 3);
    const edges = [0, 1, 111, 112, 113, 127, 128, 129, 239, 240, 255, 256, 257];
    const sab = new SharedArrayBuffer(400);
    new Uint8Array(sab).set(p);
    const later = [];
    for (const alg of ['sha512', 'sha384']) {
      const d = (...parts) => { const h = crypto.createHash(alg); for (const x of parts) h.update(x); return h.digest('hex'); };
      const splits = [];
      for (let s = 0; s <= 400; s++) splits.push(d(p.subarray(0, s), p.subarray(s)));
      console.log(alg, 'splits', splits.join(' '));
      for (const a of edges) for (const b of edges) if (b >= a) console.log(alg, 'three', a, b, d(p.subarray(0, a), p.subarray(a, b), p.subarray(b)));
      const copies = [];
      for (let s = 0; s <= 400; s += 3) {
        const h = crypto.createHash(alg).update(p.subarray(0, s));
        const c = h.copy();
        h.update(p.subarray(s));
        copies.push(c.digest('hex') + '/' + h.digest('hex'));
      }
      console.log(alg, 'copies', copies.join(' '));
      for (const n of [63487, 63488, 63489, 63488 * 2 - 1, 63488 * 2, 63488 * 2 + 128, 1048576]) console.log(alg, 'len', n, d(big.subarray(0, n)), d(big.subarray(5, n + 5)));
      console.log(alg, 'big', d(big));
      for (const step of [1000003, 65536, 63488, 4097]) {
        const h = crypto.createHash(alg);
        for (let i = 0; i < big.length; i += step) h.update(big.subarray(i, i + step));
        console.log(alg, 'big-chunks', step, h.digest('hex'));
      }
      console.log(alg, 'sab', d(new Uint8Array(sab)), d(new Uint8Array(sab, 3, 300)), d(new Int32Array(sab, 8, 60)), d(new DataView(sab, 1, 399)), d(Buffer.from(sab, 129, 130)));
      const h1 = crypto.createHash(alg); const h2 = crypto.createHash(alg); const h3 = crypto.createHash(alg).update(p.subarray(0, 50));
      for (let i = 0, j = 0; i < big.length; i += 70001, j += 131) {
        h1.update(big.subarray(i, i + 70001));
        h2.update(p.subarray(j % 400, (j % 400) + 131));
        h3.update(big.subarray(big.length - i - 70001 < 0 ? 0 : big.length - i - 70001, big.length - i));
      }
      console.log(alg, 'interleaved', h1.digest('hex'), h2.digest('hex'), h3.digest('hex'));
      const t = crypto.createHash(alg).update(big.subarray(0, 300000));
      const tc = t.copy();
      later.push(new Promise((resolve) => setTimeout(() => {
        t.update(big.subarray(300000, 700001));
        setImmediate(() => {
          crypto.createHash(alg).update(big).digest();
          tc.update(p);
          resolve(alg + ' later ' + t.digest('hex') + ' ' + tc.digest('hex'));
        });
      }, 5)));
      const k = (n) => pattern(n, 11);
      for (const n of [127, 128, 129]) console.log(alg, 'hmac', n, crypto.createHmac(alg, k(n)).update(big.subarray(0, 300001)).update(p).digest('hex'), crypto.createHmac(alg, k(n)).update(new Uint8Array(sab, 3, 200)).digest('hex'));
    }
    const chunk = Buffer.alloc(1 << 24, 0x5a);
    for (const [alg, tail] of [['sha512', 129], ['sha384', 0]]) {
      const h = crypto.createHash(alg);
      for (let i = 0; i < 32; i++) h.update(chunk);
      h.update(p.subarray(0, tail));
      console.log(alg, '2^32 bits +', tail * 8, h.digest('hex'));
    }
    Promise.all(later).then((lines) => console.log(lines.join('\\n')));
  `,
};

export default c;
