/**
 * SHA-512 / SHA-384 (FIPS 180-4) sync core for `crypto.ts`: same shape as its Sha256. The block
 * function is a wasm module of i64 ops (every host has synchronous WebAssembly; zlib needs it too,
 * ADR-0573), compiled at the first block, never at module load. Hash state (`h`, `buf`) lives in
 * the object; wasm memory is scratch for one call. Constants: the spec's 64-bit hex words.
 */
import { NotImplementedError } from '@riftydev/io';

/** Bytes of `crypto-sha512-wasm.mjs`'s output (its test pins them); layout there. */
export const SHA512_WASM =
  '0061736d0100000001050160017f00030201000503010001070902016d0200016300000a990401960402037f0c7e4180' +
  '10210141801020004107746a210202400340200120024f0d014100210303402003200120036a29030042208a210e200e' +
  '42ffff8380f0ff3f83421086200e42108842ffff8380f0ff3f8384210e200e42ff81fc87f09fc0ff0083420886200e42' +
  '088842ff81fc87f09fc0ff0083843703c005200341086a2203418001490d000b0340200320032903b005210f20032903' +
  'c804210e200f42138a200f423d8a85200f420688852003290388057c200e42018a200e42088a85200e420788857c2003' +
  '2903c0047c3703c005200341086a2203418005490d000b41002903002104410029030821054100290310210641002903' +
  '18210741002903202108410029032821094100290330210a4100290338210b410021030340200b2008420e8a20084212' +
  '8a85200842298a857c200a20082009200a8583857c20032903407c20032903c0057c210c2004421c8a200442228a8520' +
  '0442278a8520042005832006200420058583857c210d200a210b2009210a200821092007200c7c210820062107200521' +
  '0620042105200c200d7c2104200341086a2203418005490d000b4100410029030020047c370300410041002903082005' +
  '7c3703084100410029031020067c3703104100410029031820077c3703184100410029032020087c3703204100410029' +
  '032820097c37032841004100290330200a7c37033041004100290338200b7c37033820014180016a21010c000b0b0b';
const DATA = 2048;
/** Blocks per call: DATA to the end of the module's one 64 KiB page. */
const MAX_BLOCKS = (65536 - DATA) / 128;
const Wasm = globalThis.WebAssembly;

/** Hex 64-bit words as little-endian i64 bytes (wasm memory order). */
const le64 = (words: string): Uint8Array => {
  const hex = words.trim().split(/\s+/);
  const out = new Uint8Array(hex.length * 8);
  for (let i = 0; i < out.length; i++) {
    const at = 14 - 2 * (i & 7);
    out[i] = Number.parseInt(hex[i >> 3]!.slice(at, at + 2), 16);
  }
  return out;
};

const K = le64(`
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
const IV512 = le64(`
  6a09e667f3bcc908 bb67ae8584caa73b 3c6ef372fe94f82b a54ff53a5f1d36f1
  510e527fade682d1 9b05688c2b3e6c1f 1f83d9abfb41bd6b 5be0cd19137e2179
`);
const IV384 = le64(`
  cbbb9d5dc1059ed8 629a292a367cd507 9159015a3070dd17 152fecd8f70e5939
  67332667ffc00b31 8eb44a8768581511 db0c2e0d64f98fa7 47b5481dbefa4fa4
`);

/** Decoded at load, as K: no guest-replaceable string/number reads at the first block. */
const MODULE = new Uint8Array(SHA512_WASM.length / 2);
for (let i = 0; i < MODULE.length; i++) {
  MODULE[i] = Number.parseInt(SHA512_WASM.slice(2 * i, 2 * i + 2), 16);
}

interface Engine {
  readonly mem: Uint8Array;
  readonly view: DataView;
  readonly compress: (blocks: number) => void;
}
let engine: Engine | undefined;

function instantiate(): Engine {
  if (Wasm === undefined) throw new NotImplementedError('crypto.sha512 without WebAssembly');
  const { exports } = new Wasm.Instance(new Wasm.Module(MODULE));
  const { buffer } = exports.m as WebAssembly.Memory; // never grows: views stay valid
  const mem = new Uint8Array(buffer);
  mem.set(K, 64);
  engine = { mem, view: new DataView(buffer), compress: exports.c as Engine['compress'] };
  return engine;
}

export class Sha512 {
  /** H as little-endian i64s. */
  private h: Uint8Array;
  private buf = new Uint8Array(128);
  private bufLen = 0;
  private totalLen = 0;

  /** `size` 64 = SHA-512, 48 = SHA-384 (other IV, truncated output). */
  constructor(private readonly size: 64 | 48) {
    this.h = (size === 64 ? IV512 : IV384).slice();
  }

  update(bytes: Uint8Array): void {
    const len = bytes.length;
    this.totalLen += len;
    if (this.bufLen + len < 128) {
      this.buf.set(bytes, this.bufLen);
      this.bufLen += len;
      return;
    }
    const { mem, compress } = engine ?? instantiate();
    mem.set(this.h);
    let i = 0;
    if (this.bufLen > 0) {
      i = 128 - this.bufLen;
      mem.set(this.buf.subarray(0, this.bufLen), DATA);
      mem.set(bytes.subarray(0, i), DATA + this.bufLen);
      compress(1);
    }
    while (len - i >= 128) {
      // Not `>>> 7`: a 2^32 B rest wraps to 0 blocks.
      const blocks = Math.min(MAX_BLOCKS, Math.floor((len - i) / 128));
      mem.set(bytes.subarray(i, i + blocks * 128), DATA);
      compress(blocks);
      i += blocks * 128;
    }
    this.h.set(mem.subarray(0, 64));
    this.buf.set(bytes.subarray(i));
    this.bufLen = len - i;
  }

  digest(): Uint8Array {
    const { mem, view, compress } = engine ?? instantiate();
    const n = this.bufLen;
    const blocks = n < 112 ? 1 : 2;
    const end = DATA + blocks * 128;
    mem.set(this.h);
    mem.set(this.buf.subarray(0, n), DATA);
    mem[DATA + n] = 0x80;
    mem.fill(0, DATA + n + 1, end - 8);
    // 128-bit big-endian bit length: its top 64 bits 0, exact below 2^53 bits.
    const bitLen = this.totalLen * 8;
    view.setUint32(end - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(end - 4, bitLen >>> 0, false);
    compress(blocks);
    const out = new Uint8Array(this.size);
    for (let j = 0; j < this.size; j++) out[j] = mem[j ^ 7]!;
    return out;
  }
}
