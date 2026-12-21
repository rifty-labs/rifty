/**
 * SHA-512 / SHA-384 (FIPS 180-4) sync core for `crypto.ts`: same shape as its
 * Sha256. Uses an inline synchronous WebAssembly `i64` block compressor when
 * `WebAssembly` is available (native `i64.rotr`/`i64.add`, ~15–20× faster than
 * hi/lo int32 JS emulation on large tarballs) with a pure-JS fallback.
 */
const hex64 = (words: string): Int32Array =>
  Int32Array.from(
    words
      .trim()
      .split(/\s+/)
      .flatMap((w) => [
        Number.parseInt(w.slice(0, 8), 16) | 0,
        Number.parseInt(w.slice(8), 16) | 0,
      ]),
  );

const K = hex64(`
  428a2f98d728ae22 7137449123ef65cd b5c0fbcfec4d3b2f e9b5dba58189dbbc 3956c25bf348b538
  59f111f1b605d019 923f82a4af194f9b ab1c5ed5da6d8118 d807aa98a3030242 12835b0145706fbe
  243185be4ee4b28c 550c7dc3d5ffb4e2 72be5d74f27b896f 80deb1fe3b1696b1 9bdc06a725c71235
  c19bf174cf692694 e49b69c19ef14ad2 efbe4786384f25e3 0fc19dc68b8cd5b5 240ca1cc77ac9c65
  2de92c6f592b0275 4a7484aa6ea6e483 5cb0a9dcbd41fbd4 76f988da831153b5 983e5152ee66dfab
  a831c66d2db43210 b00327c898fb213f bf597fc7beef0ee4 c6e00bf33da88fc2 d5a79147930aa725
  06ca6351e003826f 142929670a0e6e70 27b70a8546d22ffc 2e1b21385c26c926 4d2c6dfc5ac42aed
  53380d139d95b3df 650a73548baf63de 766a0abb3c77b2a8 81c2c92e47edaee6 92722c851482353b
  a2bfe8a14cf10364 a81a664bbc423001 c24b8b70d0f89791 c76c51a30654be30 d192e819d6ef5218
  d69906245565a910 f40e35855771202a 106aa07032bbd1b8 19a4c116b8d2d0c8 1e376c085141ab53
  2748774cdf8eeb99 34b0bcb5e19b48a8 391c0cb3c5c95a63 4ed8aa4ae3418acb 5b9cca4f7763e373
  682e6ff3d6b2b8a3 748f82ee5defb2fc 78a5636f43172f60 84c87814a1f0ab72 8cc702081a6439ec
  90befffa23631e28 a4506cebde82bde9 bef9a3f7b2c67915 c67178f2e372532b ca273eceea26619c
  d186b8c721c0c207 eada7dd6cde0eb1e f57d4f7fee6ed178 06f067aa72176fba 0a637dc5a2c898a6
  113f9804bef90dae 1b710b35131c471b 28db77f523047d84 32caab7b40c72493 3c9ebe0a15c9bebc
  431d67c49c100d4c 4cc5d4becb3e42b6 597f299cfc657e2a 5fcb6fab3ad6faec 6c44198c4a475817
`);
const IV512 = hex64(`
  6a09e667f3bcc908 bb67ae8584caa73b 3c6ef372fe94f82b a54ff53a5f1d36f1
  510e527fade682d1 9b05688c2b3e6c1f 1f83d9abfb41bd6b 5be0cd19137e2179
`);
const IV384 = hex64(`
  cbbb9d5dc1059ed8 629a292a367cd507 9159015a3070dd17 152fecd8f70e5939
  67332667ffc00b31 8eb44a8768581511 db0c2e0d64f98fa7 47b5481dbefa4fa4
`);
const CARRY = 0x100000000;
/** Message schedule scratch for JS fallback (sync, never re-entered). */
const W = new Int32Array(160);

// --- Synchronous WebAssembly i64 SHA-512 block compressor ------------------
// Linear memory layout (2 pages = 128 KiB):
//   0..63     : H[0..7] (8 × i64 LE)
//   64..703   : K[0..79] (80 × i64 LE, seeded once at init)
//   704..1343 : W[0..79] (80 × i64 LE)
//   2048..67583: input buffer (64 KiB = 512 × 128-byte blocks)
const WASM_DATA_OFFSET = 2048;
const WASM_MAX_BLOCKS = 512;
const WASM_CHUNK_BYTES = WASM_MAX_BLOCKS * 128;

interface WasmSha512 {
  readonly memU8: Uint8Array;
  readonly memI32: Int32Array;
  readonly compress: (numBlocks: number) => void;
}

function uleb(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function sleb64(lo: number, hi: number): number[] {
  // Signed LEB128 for 64-bit integer given as unsigned 32-bit (lo, hi).
  const out: number[] = [];
  let l = lo >>> 0;
  let h = hi | 0;
  for (;;) {
    const b = l & 0x7f;
    // Arithmetic shift right by 7 on (h:l)
    l = (l >>> 7) | (h << 25);
    h = h >> 7;
    const done =
      (h === 0 && l === 0 && (b & 0x40) === 0) || (h === -1 && l === -1 && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) break;
  }
  return out;
}

function sleb32(n: number): number[] {
  const out: number[] = [];
  let v = n | 0;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
      out.push(b);
      break;
    }
    out.push(b | 0x80);
  }
  return out;
}

function section(id: number, body: number[]): number[] {
  return [id, ...uleb(body.length), ...body];
}

function buildSha512Wasm(): Uint8Array {
  // Opcodes
  const BLOCK = 0x02;
  const LOOP = 0x03;
  const END = 0x0b;
  const BR = 0x0c;
  const BR_IF = 0x0d;
  const LGET = 0x20;
  const LSET = 0x21;
  const LTEE = 0x22;
  const I64_LOAD = 0x29;
  const I64_STORE = 0x37;
  const I32_CONST = 0x41;
  const I64_CONST = 0x42;
  const I32_LT_U = 0x49;
  const I32_ADD = 0x6a;
  const I32_SHL = 0x74;
  const I64_ADD = 0x7c;
  const I64_AND = 0x83;
  const I64_OR = 0x84;
  const I64_XOR = 0x85;
  const I64_SHL = 0x86;
  const I64_SHR_U = 0x88;
  const I64_ROTR = 0x8a;
  const VOID = 0x40;

  // Locals:
  // 0: numBlocks (i32 param)
  // 1: blkPtr (i32), 2: endPtr (i32), 3: i (i32)
  // 4..11: a, b, c, d, e, f, g, h (i64)
  // 12: t1 (i64), 13: t2 (i64), 14: x (i64), 15: y (i64)
  const L_N = 0;
  const L_BLK = 1;
  const L_END = 2;
  const L_I = 3;
  const L_A = 4;
  const L_B = 5;
  const L_C = 6;
  const L_D = 7;
  const L_E = 8;
  const L_F = 9;
  const L_G = 10;
  const L_H = 11;
  const L_T1 = 12;
  const L_T2 = 13;
  const L_X = 14;
  const L_Y = 15;

  const i32c = (v: number) => [I32_CONST, ...sleb32(v)];
  const i64c = (lo: number, hi: number) => [I64_CONST, ...sleb64(lo, hi)];
  const load64 = (off: number) => [I64_LOAD, 3, ...uleb(off)];
  const store64 = (off: number) => [I64_STORE, 3, ...uleb(off)];
  const rotr64 = (loc: number, r: number) => [LGET, loc, ...i64c(r, 0), I64_ROTR];

  const code: number[] = [
    // Local declarations: 3 × i32, 12 × i64
    2,
    3,
    0x7f,
    12,
    0x7e,

    // blkPtr = 2048; endPtr = 2048 + (numBlocks << 7)
    ...i32c(WASM_DATA_OFFSET),
    LSET,
    L_BLK,
    ...i32c(WASM_DATA_OFFSET),
    LGET,
    L_N,
    ...i32c(7),
    I32_SHL,
    I32_ADD,
    LSET,
    L_END,

    // Outer block loop: while (blkPtr < endPtr)
    BLOCK,
    VOID,
    LOOP,
    VOID,
    LGET,
    L_BLK,
    LGET,
    L_END,
    I32_LT_U,
    0x45, // i32.eqz
    BR_IF,
    1,

    // 1. Load 16 BE i64 words from [blkPtr + i] into W[704 + i]
    ...i32c(0),
    LSET,
    L_I,
    LOOP,
    VOID,
    // addr for W store
    LGET,
    L_I,
    // x = i64.load(blkPtr + i)
    LGET,
    L_BLK,
    LGET,
    L_I,
    I32_ADD,
    ...load64(0),
    // bswap64(x):
    // step 1: swap 32-bit halves -> x = rotr(x, 32)
    ...i64c(32, 0),
    I64_ROTR,
    LSET,
    L_X,
    // step 2: swap 16-bit pairs
    LGET,
    L_X,
    ...i64c(0x0000ffff, 0x0000ffff),
    I64_AND,
    ...i64c(16, 0),
    I64_SHL,
    LGET,
    L_X,
    ...i64c(16, 0),
    I64_SHR_U,
    ...i64c(0x0000ffff, 0x0000ffff),
    I64_AND,
    I64_OR,
    LSET,
    L_X,
    // step 3: swap 8-bit pairs
    LGET,
    L_X,
    ...i64c(0x00ff00ff, 0x00ff00ff),
    I64_AND,
    ...i64c(8, 0),
    I64_SHL,
    LGET,
    L_X,
    ...i64c(8, 0),
    I64_SHR_U,
    ...i64c(0x00ff00ff, 0x00ff00ff),
    I64_AND,
    I64_OR,
    ...store64(704),
    // i += 8; continue if i < 128
    LGET,
    L_I,
    ...i32c(8),
    I32_ADD,
    LTEE,
    L_I,
    ...i32c(128),
    I32_LT_U,
    BR_IF,
    0,
    END,

    // 2. Expand W[16..79]: i = 128..632 step 8
    LOOP,
    VOID,
    // x = W[704 + i - 120] = W[584 + i] (W[t-15])
    LGET,
    L_I,
    ...load64(584),
    LSET,
    L_X,
    // y = W[704 + i - 16] = W[688 + i] (W[t-2])
    LGET,
    L_I,
    ...load64(688),
    LSET,
    L_Y,
    // W[704 + i] = s1(y) + W[648 + i] + s0(x) + W[576 + i]
    LGET,
    L_I,
    // s1(y) = rotr(19) ^ rotr(61) ^ (y >>> 6)
    ...rotr64(L_Y, 19),
    ...rotr64(L_Y, 61),
    I64_XOR,
    LGET,
    L_Y,
    ...i64c(6, 0),
    I64_SHR_U,
    I64_XOR,
    // + W[t-7] = W[648 + i]
    LGET,
    L_I,
    ...load64(648),
    I64_ADD,
    // + s0(x) = rotr(1) ^ rotr(8) ^ (x >>> 7)
    ...rotr64(L_X, 1),
    ...rotr64(L_X, 8),
    I64_XOR,
    LGET,
    L_X,
    ...i64c(7, 0),
    I64_SHR_U,
    I64_XOR,
    I64_ADD,
    // + W[t-16] = W[576 + i]
    LGET,
    L_I,
    ...load64(576),
    I64_ADD,
    ...store64(704),
    LGET,
    L_I,
    ...i32c(8),
    I32_ADD,
    LTEE,
    L_I,
    ...i32c(640),
    I32_LT_U,
    BR_IF,
    0,
    END,

    // 3. Load working vars a..h from H[0..56]
    ...i32c(0),
    ...load64(0),
    LSET,
    L_A,
    ...i32c(0),
    ...load64(8),
    LSET,
    L_B,
    ...i32c(0),
    ...load64(16),
    LSET,
    L_C,
    ...i32c(0),
    ...load64(24),
    LSET,
    L_D,
    ...i32c(0),
    ...load64(32),
    LSET,
    L_E,
    ...i32c(0),
    ...load64(40),
    LSET,
    L_F,
    ...i32c(0),
    ...load64(48),
    LSET,
    L_G,
    ...i32c(0),
    ...load64(56),
    LSET,
    L_H,

    // 4. 80 rounds: i = 0..632 step 8
    ...i32c(0),
    LSET,
    L_I,
    LOOP,
    VOID,
    // t1 = h + S1(e) + Ch(e,f,g) + K[64+i] + W[704+i]
    LGET,
    L_H,
    ...rotr64(L_E, 14),
    ...rotr64(L_E, 18),
    I64_XOR,
    ...rotr64(L_E, 41),
    I64_XOR,
    I64_ADD,
    // Ch(e,f,g) = (e & f) ^ ((~e) & g)
    LGET,
    L_E,
    LGET,
    L_F,
    I64_AND,
    LGET,
    L_E,
    ...i64c(0xffffffff, 0xffffffff),
    I64_XOR,
    LGET,
    L_G,
    I64_AND,
    I64_XOR,
    I64_ADD,
    LGET,
    L_I,
    ...load64(64),
    I64_ADD,
    LGET,
    L_I,
    ...load64(704),
    I64_ADD,
    LSET,
    L_T1,
    // t2 = S0(a) + Maj(a,b,c)
    ...rotr64(L_A, 28),
    ...rotr64(L_A, 34),
    I64_XOR,
    ...rotr64(L_A, 39),
    I64_XOR,
    LGET,
    L_A,
    LGET,
    L_B,
    I64_AND,
    LGET,
    L_A,
    LGET,
    L_C,
    I64_AND,
    I64_XOR,
    LGET,
    L_B,
    LGET,
    L_C,
    I64_AND,
    I64_XOR,
    I64_ADD,
    LSET,
    L_T2,
    // Shift working registers
    LGET,
    L_G,
    LSET,
    L_H,
    LGET,
    L_F,
    LSET,
    L_G,
    LGET,
    L_E,
    LSET,
    L_F,
    LGET,
    L_D,
    LGET,
    L_T1,
    I64_ADD,
    LSET,
    L_E,
    LGET,
    L_C,
    LSET,
    L_D,
    LGET,
    L_B,
    LSET,
    L_C,
    LGET,
    L_A,
    LSET,
    L_B,
    LGET,
    L_T1,
    LGET,
    L_T2,
    I64_ADD,
    LSET,
    L_A,
    // i += 8; loop while i < 640
    LGET,
    L_I,
    ...i32c(8),
    I32_ADD,
    LTEE,
    L_I,
    ...i32c(640),
    I32_LT_U,
    BR_IF,
    0,
    END,

    // 5. H[j] += workingVar[j]
    ...[L_A, L_B, L_C, L_D, L_E, L_F, L_G, L_H].flatMap((loc, j) => [
      ...i32c(0),
      ...i32c(0),
      ...load64(j * 8),
      LGET,
      loc,
      I64_ADD,
      ...store64(j * 8),
    ]),

    // 6. blkPtr += 128; continue outer loop
    LGET,
    L_BLK,
    ...i32c(128),
    I32_ADD,
    LSET,
    L_BLK,
    BR,
    0,
    END,
    END,
    END,
  ];

  const typeSec = section(1, [1, 0x60, 1, 0x7f, 0]); // (i32) -> ()
  const funcSec = section(3, [1, 0]); // func 0 uses type 0
  const memSec = section(5, [1, 0x00, 2]); // memory min 2 pages (128 KiB)
  const expSec = section(7, [
    2,
    1,
    0x6d, // "m" -> memory 0
    0x02,
    0,
    1,
    0x63, // "c" -> func 0
    0x00,
    0,
  ]);
  const codeSec = section(10, [1, ...uleb(code.length), ...code]);
  return new Uint8Array([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...typeSec,
    ...funcSec,
    ...memSec,
    ...expSec,
    ...codeSec,
  ]);
}

let cachedWasm: WasmSha512 | null | undefined;
function getWasmSha512(): WasmSha512 | null {
  if (cachedWasm !== undefined) return cachedWasm;
  try {
    if (typeof WebAssembly === 'undefined') {
      cachedWasm = null;
      return null;
    }
    const mod = new WebAssembly.Module(buildSha512Wasm() as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.m as WebAssembly.Memory;
    const compress = inst.exports.c as (numBlocks: number) => void;
    const memU8 = new Uint8Array(mem.buffer);
    const memI32 = new Int32Array(mem.buffer);
    // Seed K[0..79] at byte offset 64 (Int32 index 16) as LE i64 (lo first, hi second).
    for (let j = 0; j < 80; j++) {
      memI32[16 + j * 2] = K[j * 2 + 1]!;
      memI32[16 + j * 2 + 1] = K[j * 2]!;
    }
    cachedWasm = { memU8, memI32, compress };
    return cachedWasm;
  } catch {
    cachedWasm = null;
    return null;
  }
}

export class Sha512 {
  private h: Int32Array;
  private buf = new Uint8Array(128);
  private bufLen = 0;
  private totalLen = 0;

  /** `size` 64 = SHA-512, 48 = SHA-384 (other IV, truncated output). */
  constructor(private readonly size: 64 | 48) {
    this.h = (size === 64 ? IV512 : IV384).slice();
  }

  update(bytes: Uint8Array): void {
    const len = bytes.length;
    if (len === 0) return;
    this.totalLen += len;
    let i = 0;

    const wasm = getWasmSha512();
    if (wasm !== null) {
      // Load H into WASM memory once for the whole update() call.
      const h = this.h;
      const m32 = wasm.memI32;
      const m8 = wasm.memU8;
      let loaded = false;
      const loadH = (): void => {
        if (loaded) return;
        for (let j = 0; j < 8; j++) {
          m32[j * 2] = h[j * 2 + 1]!;
          m32[j * 2 + 1] = h[j * 2]!;
        }
        loaded = true;
      };
      if (this.bufLen > 0) {
        const need = 128 - this.bufLen;
        if (len < need) {
          this.buf.set(bytes, this.bufLen);
          this.bufLen += len;
          return;
        }
        loadH();
        m8.set(this.buf.subarray(0, this.bufLen), WASM_DATA_OFFSET);
        m8.set(bytes.subarray(0, need), WASM_DATA_OFFSET + this.bufLen);
        wasm.compress(1);
        this.bufLen = 0;
        i = need;
      }
      if (len - i >= 128) {
        loadH();
        while (len - i >= 128) {
          const avail = len - i;
          const chunk = avail >= WASM_CHUNK_BYTES ? WASM_CHUNK_BYTES : avail & ~127;
          m8.set(bytes.subarray(i, i + chunk), WASM_DATA_OFFSET);
          wasm.compress(chunk >>> 7);
          i += chunk;
        }
      }
      if (loaded) {
        for (let j = 0; j < 8; j++) {
          h[j * 2] = m32[j * 2 + 1]!;
          h[j * 2 + 1] = m32[j * 2]!;
        }
      }
      if (i < len) {
        this.buf.set(bytes.subarray(i), 0);
        this.bufLen = len - i;
      }
      return;
    }

    // Pure-JS fallback when WebAssembly is unavailable.
    while (i < len) {
      const take = Math.min(128 - this.bufLen, len - i);
      this.buf.set(bytes.subarray(i, i + take), this.bufLen);
      this.bufLen += take;
      i += take;
      if (this.bufLen === 128) {
        this.processBlock(this.buf);
        this.bufLen = 0;
      }
    }
  }

  digest(): Uint8Array {
    const bitLen = this.totalLen * 8;
    this.buf[this.bufLen++] = 0x80;
    const wasm = getWasmSha512();
    if (wasm !== null) {
      const h = this.h;
      const m32 = wasm.memI32;
      const m8 = wasm.memU8;
      for (let j = 0; j < 8; j++) {
        m32[j * 2] = h[j * 2 + 1]!;
        m32[j * 2 + 1] = h[j * 2]!;
      }
      let blocks = 1;
      let padOff = WASM_DATA_OFFSET;
      if (this.bufLen > 112) {
        this.buf.fill(0, this.bufLen);
        m8.set(this.buf, WASM_DATA_OFFSET);
        blocks = 2;
        padOff = WASM_DATA_OFFSET + 128;
        m8.fill(0, padOff, padOff + 120);
      } else {
        this.buf.fill(0, this.bufLen, 120);
        m8.set(this.buf.subarray(0, 120), WASM_DATA_OFFSET);
      }
      const view = new DataView(m8.buffer, padOff, 128);
      view.setUint32(120, Math.floor(bitLen / CARRY), false);
      view.setUint32(124, bitLen >>> 0, false);
      wasm.compress(blocks);
      for (let j = 0; j < 8; j++) {
        h[j * 2] = m32[j * 2 + 1]!;
        h[j * 2 + 1] = m32[j * 2]!;
      }
    } else {
      if (this.bufLen > 112) {
        this.buf.fill(0, this.bufLen);
        this.processBlock(this.buf);
        this.bufLen = 0;
      }
      this.buf.fill(0, this.bufLen, 120);
      const view = new DataView(this.buf.buffer, this.buf.byteOffset, 128);
      view.setUint32(120, Math.floor(bitLen / CARRY), false);
      view.setUint32(124, bitLen >>> 0, false);
      this.processBlock(this.buf);
    }
    const out = new Uint8Array(this.size);
    const outView = new DataView(out.buffer);
    for (let j = 0; j < this.size / 4; j++) outView.setInt32(j * 4, this.h[j]!, false);
    return out;
  }

  private processBlock(block: Uint8Array): void {
    const w = W;
    const view = new DataView(block.buffer, block.byteOffset, 128);
    for (let i = 0; i < 32; i++) w[i] = view.getInt32(i * 4, false);
    for (let i = 32; i < 160; i += 2) {
      let xh = w[i - 30]!;
      let xl = w[i - 29]!;
      const s0h = ((xh >>> 1) | (xl << 31)) ^ ((xh >>> 8) | (xl << 24)) ^ (xh >>> 7);
      const s0l = ((xl >>> 1) | (xh << 31)) ^ ((xl >>> 8) | (xh << 24)) ^ ((xl >>> 7) | (xh << 25));
      xh = w[i - 4]!;
      xl = w[i - 3]!;
      const s1h = ((xh >>> 19) | (xl << 13)) ^ ((xl >>> 29) | (xh << 3)) ^ (xh >>> 6);
      const s1l =
        ((xl >>> 19) | (xh << 13)) ^ ((xh >>> 29) | (xl << 3)) ^ ((xl >>> 6) | (xh << 26));
      const lo = (s1l >>> 0) + (w[i - 13]! >>> 0) + (s0l >>> 0) + (w[i - 31]! >>> 0);
      w[i + 1] = lo;
      w[i] = s1h + w[i - 14]! + s0h + w[i - 32]! + ((lo / CARRY) | 0);
    }
    const h = this.h;
    let [ah, al, bh, bl, ch, cl, dh, dl] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    let [eh, el, fh, fl, gh, gl, hh, hl] = [
      h[8]!,
      h[9]!,
      h[10]!,
      h[11]!,
      h[12]!,
      h[13]!,
      h[14]!,
      h[15]!,
    ];
    for (let i = 0; i < 160; i += 2) {
      const S1h =
        ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23));
      const S1l =
        ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
      const t1l =
        (hl >>> 0) +
        (S1l >>> 0) +
        (((el & fl) ^ (~el & gl)) >>> 0) +
        (K[i + 1]! >>> 0) +
        (w[i + 1]! >>> 0);
      const t1h = hh + S1h + ((eh & fh) ^ (~eh & gh)) + K[i]! + w[i]! + ((t1l / CARRY) | 0);
      const S0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25));
      const S0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
      const t2l = (S0l >>> 0) + (((al & bl) ^ (al & cl) ^ (bl & cl)) >>> 0);
      const t2h = S0h + ((ah & bh) ^ (ah & ch) ^ (bh & ch)) + ((t2l / CARRY) | 0);
      hh = gh;
      hl = gl;
      gh = fh;
      gl = fl;
      fh = eh;
      fl = el;
      const nel = (dl >>> 0) + (t1l >>> 0);
      eh = (dh + t1h + ((nel / CARRY) | 0)) | 0;
      el = nel | 0;
      dh = ch;
      dl = cl;
      ch = bh;
      cl = bl;
      bh = ah;
      bl = al;
      const nal = (t1l >>> 0) + (t2l >>> 0);
      ah = (t1h + t2h + ((nal / CARRY) | 0)) | 0;
      al = nal | 0;
    }
    const add = (j: number, xh: number, xl: number): void => {
      const lo = (h[j + 1]! >>> 0) + (xl >>> 0);
      h[j + 1] = lo;
      h[j] = h[j]! + xh + ((lo / CARRY) | 0);
    };
    add(0, ah, al);
    add(2, bh, bl);
    add(4, ch, cl);
    add(6, dh, dl);
    add(8, eh, el);
    add(10, fh, fl);
    add(12, gh, gl);
    add(14, hh, hl);
  }
}
