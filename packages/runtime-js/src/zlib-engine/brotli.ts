/** The engine of `brotli.wasm`, with what drives it: in browsers the file's own `rifty:brotli` section (ADR-0692). */
import { BrotliContext } from './brotli-context';
import { type EngineExports, WasmEngine, ZlibEngineError } from './wasm-engine';

/** `availIn`, `nextIn`, `availOut`, `nextOut` are addresses of in/out arguments. */
interface BrotliExports extends EngineExports {
  BrotliEncoderCreateInstance(alloc: 0, free: 0, opaque: 0): number;
  BrotliEncoderDestroyInstance(state: number): void;
  BrotliEncoderSetParameter(state: number, key: number, value: number): number;
  BrotliEncoderPrepareDictionary(
    type: number,
    size: number,
    data: number,
    quality: number,
    alloc: 0,
    free: 0,
    opaque: 0,
  ): number;
  BrotliEncoderDestroyPreparedDictionary(dictionary: number): void;
  BrotliEncoderAttachPreparedDictionary(state: number, dictionary: number): number;
  BrotliEncoderCompressStream(
    state: number,
    op: number,
    availIn: number,
    nextIn: number,
    availOut: number,
    nextOut: number,
    total: 0,
  ): number;
  /** An allocation of this state failed, at any call (`generate-zlib-wasm.mjs`). */
  rifty_encoder_out_of_memory(state: number): number;
  BrotliDecoderCreateInstance(alloc: 0, free: 0, opaque: 0): number;
  BrotliDecoderDestroyInstance(state: number): void;
  BrotliDecoderSetParameter(state: number, key: number, value: number): number;
  BrotliDecoderAttachDictionary(state: number, type: number, size: number, data: number): number;
  BrotliDecoderDecompressStream(
    state: number,
    availIn: number,
    nextIn: number,
    availOut: number,
    nextOut: number,
    total: 0,
  ): number;
  BrotliDecoderGetErrorCode(state: number): number;
  BrotliDecoderErrorString(code: number): number;
}

export class BrotliEngine extends WasmEngine<BrotliExports> {
  constructor(source: Uint8Array | (() => WebAssembly.Module)) {
    super('brotli.wasm', source);
    // zlib.wasm loads the same way: a mixed-up file is named here, not at its first missing export.
    if (this.x.BrotliDecoderCreateInstance === undefined)
      throw new ZlibEngineError('brotli.wasm', 'another file');
  }

  /** The state of one handle. */
  context(mode: number): BrotliContext {
    return new BrotliContext(this, mode);
  }
}
