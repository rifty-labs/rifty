import type { Plugin } from 'esbuild';

export interface WorkbenchWorkerGraphOptions {
  readonly outdir: string;
  /** The COI workers by default. */
  readonly entries?: Readonly<Record<string, string>>;
  readonly extraEntries?: Readonly<Record<string, string>>;
  readonly entryNames?: string;
  readonly chunkNames?: string;
  readonly minify?: boolean;
  readonly minifyWhitespace?: boolean;
  readonly sourcemap?: boolean;
  readonly footer?: string;
  readonly plugins?: readonly Plugin[];
}

export interface WorkbenchWorkerOutputFile {
  readonly path: string;
  readonly contents: Uint8Array;
  readonly text: string;
}

export interface WorkbenchWorkerGraphResult {
  readonly workerResult: {
    readonly outputFiles: readonly WorkbenchWorkerOutputFile[];
  };
  readonly entryOutputs: Readonly<Record<string, string>>;
  readonly wasmSources: Readonly<
    Record<
      | 'quickjs.wasm'
      | 'sql-wasm.wasm'
      | 'amaro.wasm'
      | 'node-crypto.wasm'
      | 'http-parser.wasm'
      | 'zlib.wasm'
      | 'brotli.wasm'
      | 'node-assert.js'
      | 'node-comparisons.js'
      | 'node-domain.js'
      | 'node-members.js'
      | 'node-sockets.js'
      | 'node-websocket.js'
      | 'node-glob.js'
      | 'node-test.js'
      | 'vm-engine.js'
      | 'module-hooks.js'
      | 'parcel-watcher.js'
      | 'better-sqlite3.wasm'
      | 'fs-cp.js'
      | 'watch-mode.js'
      | 'node-options.js'
      | 'node-source-map.js',
      string
    >
  >;
}

export const WORKBENCH_WASM_SOURCES: WorkbenchWorkerGraphResult['wasmSources'];

export function buildWorkbenchWorkerGraph(
  options: WorkbenchWorkerGraphOptions,
): Promise<WorkbenchWorkerGraphResult>;

/** The published `dist/assets` worker graphs: COI, then no-COI. */
export function buildPublishedWorkerGraphs(
  outdir?: string,
): Promise<[WorkbenchWorkerGraphResult, WorkbenchWorkerGraphResult]>;
