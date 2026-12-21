/**
 * `@riftydev/runtime-js/internal/worker-realm`: what a kernel worker sets up before it has a
 * program, and the RPC file system. No module loader: a bundler gives a worker all that any worker
 * of its graph takes from `./internal`, also one that never loads a module (WASI, TypeScript).
 */
export { installFetchKeepalive } from './builtins/fetch-keepalive.ts';
// Node's fetch, the `fetch` part an entry that carries it hands in (ADR-0622).
export { nodeFetch } from './builtins/fetch/install.ts';
export { installHostAsyncKeepalive } from './builtins/host-async-keepalive.ts';
export { QUICKJS_WASM_URL_ENV } from './builtins/vm/engine-name.ts';
export { installNodeRuntime } from './ipc/node-runtime.ts';
export { type SyncBinaryCall, type SyncCall, SyncRpcFsSync } from './ipc/sync-rpc-fs.ts';
export { installEventLoopKeepalive } from './internal/event-loop-keepalive.ts';
