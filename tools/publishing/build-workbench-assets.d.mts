export interface WorkbenchWorkerGraphOptions {
  readonly outdir: string;
  /** The COI workers by default. */
  readonly entries?: Readonly<Record<string, string>>;
  readonly extraEntries?: Readonly<Record<string, string>>;
  readonly entryNames?: string;
  readonly chunkNames?: string;
  readonly minify?: boolean;
  readonly sourcemap?: boolean;
  readonly footer?: string;
}

export interface WorkbenchWorkerOutputFile {
  readonly path: string;
  readonly contents: Uint8Array;
}

export interface WorkbenchWorkerGraphResult {
  readonly workerResult: {
    readonly outputFiles: readonly WorkbenchWorkerOutputFile[];
  };
  readonly entryOutputs: Readonly<Record<string, string>>;
  readonly wasmSources: Readonly<
    Record<
      'quickjs.wasm' | 'sql-wasm.wasm' | 'node-crypto.wasm' | 'zlib.wasm' | 'vm-engine.js',
      string
    >
  >;
}

export function buildWorkbenchWorkerGraph(
  options: WorkbenchWorkerGraphOptions,
): Promise<WorkbenchWorkerGraphResult>;
