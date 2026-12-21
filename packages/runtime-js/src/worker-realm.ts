/**
 * `@riftydev/runtime-js/internal/worker-realm`: what a kernel worker sets up before it has a
 * program, and the RPC file system. No module loader: a bundler gives a worker all that any worker
 * of its graph takes from `./internal`, also one that never loads a module (WASI, TypeScript).
 */
export { installFetchKeepalive } from './builtins/fetch-keepalive.ts';
export { installHostAsyncKeepalive } from './builtins/host-async-keepalive.ts';
export { QUICKJS_WASM_URL_ENV, loadSelectedVmEngine } from './builtins/vm/engine-name.ts';
export { installNodeRuntime } from './ipc/node-runtime.ts';
export { type SyncBinaryCall, type SyncCall, SyncRpcFsSync } from './ipc/sync-rpc-fs.ts';
export { installEventLoopKeepalive } from './internal/event-loop-keepalive.ts';
