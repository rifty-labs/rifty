import { realm } from './realm';

const { RangeError } = realm;

/** The engine's 4 GiB wasm32 space is exhausted: `malloc` returned 0. */
export class WasmMemoryError extends RangeError {
  constructor(size: number) {
    super(`zlib.wasm: malloc(${size}) failed: wasm memory exhausted`);
    this.name = 'RangeError';
  }
}

/** wasm32 z_stream: 14 × 4 bytes. */
export const Z_STREAM_SIZE = 56;
/** z_stream field offsets (zlib.h order). */
export const ZS = {
  nextIn: 0,
  availIn: 4,
  nextOut: 12,
  availOut: 16,
  msg: 24,
} as const;
