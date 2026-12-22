#!/usr/bin/env node
/**
 * Generator of `SHA512_WASM` in `crypto-sha512.ts`: the FIPS 180-4 SHA-512 block function as a
 * wasm MVP module (i64 ops, no imports), written below as WAT instructions. Dev-only, never
 * bundled; `crypto-sha512.test.ts` pins the literal to this output. `node crypto-sha512-wasm.mjs`
 * prints the hex.
 *
 * Exports `m` (memory, 1 page) and `c(n)`: compress the n 128-byte blocks at DATA into H.
 * Layout (i64 little-endian): H 0..63, K 64..703 (seeded by the caller), W 704..1343, DATA 2048..
 */
import { pathToFileURL } from 'node:url';

const DATA = 2048;

const uleb = (value) => {
  const out = [];
  let n = value;
  do {
    const b = n & 0x7f;
    n >>>= 7;
    out.push(n ? b | 0x80 : b);
  } while (n);
  return out;
};
const sleb = (v) => {
  const out = [];
  let n = BigInt.asIntN(64, BigInt(v));
  for (;;) {
    const b = Number(n & 0x7fn);
    n >>= 7n;
    if ((n === 0n && !(b & 0x40)) || (n === -1n && b & 0x40)) return [...out, b];
    out.push(b | 0x80);
  }
};

const LOCALS = ['n', 'p', 'end', 'i', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 't1', 't2', 'x', 'y'];
const OPS = {
  block: [0x02, 0x40],
  loop: [0x03, 0x40],
  end: [0x0b],
  br: [0x0c],
  br_if: [0x0d],
  'local.get': [0x20],
  'local.set': [0x21],
  'local.tee': [0x22],
  'i64.load': [0x29, 3], // align 8; then the offset
  'i64.store': [0x37, 3],
  'i32.const': [0x41],
  'i64.const': [0x42],
  'i32.lt_u': [0x49],
  'i32.ge_u': [0x4f],
  'i32.add': [0x6a],
  'i32.shl': [0x74],
  'i64.add': [0x7c],
  'i64.and': [0x83],
  'i64.or': [0x84],
  'i64.xor': [0x85],
  'i64.shl': [0x86],
  'i64.shr_u': [0x88],
  'i64.rotr': [0x8a],
};

/** WAT instructions (flat, one immediate at most) → bytes. */
function assemble(text) {
  const words = text.split(/\s+/).filter(Boolean);
  const out = [];
  for (let k = 0; k < words.length; k++) {
    const op = OPS[words[k]];
    if (op === undefined) throw new Error(`unknown op ${words[k]}`);
    out.push(...op);
    if (/^local\./.test(words[k])) out.push(LOCALS.indexOf(words[++k]));
    else if (/const$/.test(words[k])) out.push(...sleb(words[++k]));
    else if (/^(i64\.(load|store)|br(_if)?)$/.test(words[k])) out.push(...uleb(Number(words[++k])));
  }
  return out;
}

const rotr = (l, r) => `local.get ${l} i64.const ${r} i64.rotr`;
const shr = (l, r) => `local.get ${l} i64.const ${r} i64.shr_u`;
/** `i += 8`, loop while `i < limit`. */
const next = (limit) =>
  `local.get i i32.const 8 i32.add local.tee i i32.const ${limit} i32.lt_u br_if 0 end`;
/** Swap the `bits`-wide lanes of the i64 on the stack. */
const swap = (mask, bits) => `local.set x
  local.get x i64.const ${mask} i64.and i64.const ${bits} i64.shl
  local.get x i64.const ${bits} i64.shr_u i64.const ${mask} i64.and i64.or`;
const VARS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

const body = assemble(
  `
  i32.const ${DATA} local.set p
  i32.const ${DATA} local.get n i32.const 7 i32.shl i32.add local.set end
  block loop
    local.get p local.get end i32.ge_u br_if 1
    ;; W[0..15]: the block's big-endian words
    i32.const 0 local.set i
    loop
      local.get i
      local.get p local.get i i32.add i64.load 0 i64.const 32 i64.rotr
      ${swap(0x0000ffff0000ffffn, 16)} ${swap(0x00ff00ff00ff00ffn, 8)}
      i64.store 704
    ${next(128)}
    ;; W[t] = σ1(W[t-2]) + W[t-7] + σ0(W[t-15]) + W[t-16]
    loop
      local.get i
      local.get i i64.load ${704 - 16} local.set y
      local.get i i64.load ${704 - 120} local.set x
      ${rotr('y', 19)} ${rotr('y', 61)} i64.xor ${shr('y', 6)} i64.xor
      local.get i i64.load ${704 - 56} i64.add
      ${rotr('x', 1)} ${rotr('x', 8)} i64.xor ${shr('x', 7)} i64.xor i64.add
      local.get i i64.load ${704 - 128} i64.add
      i64.store 704
    ${next(640)}
    ${VARS.map((v, j) => `i32.const 0 i64.load ${j * 8} local.set ${v}`).join(' ')}
    i32.const 0 local.set i
    loop
      ;; t1 = h + Σ1(e) + Ch(e, f, g) + K[t] + W[t]
      local.get h
      ${rotr('e', 14)} ${rotr('e', 18)} i64.xor ${rotr('e', 41)} i64.xor i64.add
      local.get g local.get e local.get f local.get g i64.xor i64.and i64.xor i64.add
      local.get i i64.load 64 i64.add
      local.get i i64.load 704 i64.add
      local.set t1
      ;; t2 = Σ0(a) + Maj(a, b, c)
      ${rotr('a', 28)} ${rotr('a', 34)} i64.xor ${rotr('a', 39)} i64.xor
      local.get a local.get b i64.and local.get c local.get a local.get b i64.xor i64.and i64.xor
      i64.add local.set t2
      local.get g local.set h local.get f local.set g local.get e local.set f
      local.get d local.get t1 i64.add local.set e
      local.get c local.set d local.get b local.set c local.get a local.set b
      local.get t1 local.get t2 i64.add local.set a
    ${next(640)}
    ${VARS.map((v, j) => `i32.const 0 i32.const 0 i64.load ${j * 8} local.get ${v} i64.add i64.store ${j * 8}`).join(' ')}
    local.get p i32.const 128 i32.add local.set p
    br 0
  end end
  end
`.replace(/;;[^\n]*/g, ''),
);

const section = (id, bytes) => [id, ...uleb(bytes.length), ...bytes];

/** The module's bytes. */
export function sha512Wasm() {
  return new Uint8Array([
    ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00],
    ...section(1, [1, 0x60, 1, 0x7f, 0]), // type: (i32) -> ()
    ...section(3, [1, 0]),
    ...section(5, [1, 0, 1]), // memory: 1 page, no max
    ...section(7, [2, 1, 0x6d, 0x02, 0, 1, 0x63, 0x00, 0]), // "m" memory, "c" func
    // locals: 3 × i32, 12 × i64
    ...section(10, [1, ...uleb(body.length + 5), 2, 3, 0x7f, 12, 0x7e, ...body]),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(Buffer.from(sha512Wasm()).toString('hex'));
}
