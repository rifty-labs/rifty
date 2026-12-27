/** The engine of `zlib.wasm`, with what drives it: in browsers the file's own `rifty:zlib` section (ADR-0640). */
import { byteLengthOf } from '@riftydev/io/internal';
import { ZlibContext } from './context';
import { type EngineExports, WasmEngine } from './wasm-engine';

interface ZlibExports extends EngineExports {
  zlibVersion(): number;
  deflateInit2_(
    strm: number,
    level: number,
    method: number,
    windowBits: number,
    memLevel: number,
    strategy: number,
    version: number,
    streamSize: number,
  ): number;
  inflateInit2_(strm: number, windowBits: number, version: number, streamSize: number): number;
  deflate(strm: number, flush: number): number;
  inflate(strm: number, flush: number): number;
  deflateEnd(strm: number): number;
  inflateEnd(strm: number): number;
  deflateReset(strm: number): number;
  inflateReset(strm: number): number;
  deflateParams(strm: number, level: number, strategy: number): number;
  deflateSetDictionary(strm: number, dict: number, length: number): number;
  inflateSetDictionary(strm: number, dict: number, length: number): number;
  crc32(crc: number, buf: number, length: number): number;
}

export class ZlibEngine extends WasmEngine<ZlibExports> {
  /** `zlibVersion()` — the pointer deflateInit2_/inflateInit2_ check against. */
  readonly version: number;

  constructor(source: Uint8Array | (() => WebAssembly.Module)) {
    super('zlib.wasm', source);
    this.version = this.x.zlibVersion();
  }

  /** The state of one handle. */
  context(mode: number): ZlibContext {
    return new ZlibContext(this, mode);
  }

  crc32(bytes: Uint8Array, value: number): number {
    const ptr = this.copyIn(bytes);
    try {
      return this.x.crc32(value, ptr, byteLengthOf(bytes)) >>> 0;
    } finally {
      this.free(ptr);
    }
  }
}
