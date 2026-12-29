/** `emnapi` 1.11.3 (`tools/publishing/better-sqlite3/vendor`), what `binding.ts` takes of it. Inside `better-sqlite3.wasm`. */
declare module 'emnapi-core' {
  type Functions = Record<string, WebAssembly.ImportValue>;
  export function createNapiModule(options: { context: object }): {
    readonly imports: {
      readonly env: Functions;
      readonly napi: Functions;
      readonly emnapi: Functions;
    };
    readonly exports: unknown;
    init(options: {
      instance: WebAssembly.Instance;
      module: WebAssembly.Module;
      memory: WebAssembly.Memory;
      table: WebAssembly.Table;
    }): void;
  };
}
declare module 'emnapi-runtime' {
  export function createContext(): object;
}
