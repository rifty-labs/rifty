/** Both engines, for who bundles them: the isolate guest (`index.ts`). Browsers read them with their wasm (`from-file.ts`). */
export { BrotliEngine } from './brotli';
export { ZlibEngineError } from './wasm-engine';
export { ZlibEngine } from './zlib';
