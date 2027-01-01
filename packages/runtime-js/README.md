# @riftydev/runtime-js

Node-compatible JS runtime that runs inside a Web Worker on top of the host JS engine.

## Public surface

```ts
import { spawnRuntime } from '@riftydev/runtime-js';
import { detectCapabilities } from '@riftydev/runtime-js/env/capabilities';
import { createModuleLoader, preloadTsconfigPaths } from '@riftydev/runtime-js/loader';
```

- `spawnRuntime` — host-side controller. Boots a Worker, exposes `eval(code)`, `fs.readFile()` / `fs.writeFile()`, `reset()`, `dispose()`, and an event stream of stdout/stderr/exit/error.
- `createModuleLoader(vfs, opts)` — pure module loader (CJS + ESM + interop). Browser/worker/Node compatible — tests use it in Node directly. `node:assert`, `node:test`, `node:zlib`, `node:crypto` keys and `fs.glob` read their files on first use: serve them as [rifty's README](https://github.com/rifty-labs/rifty/blob/main/packages/rifty/README.md#files-read-on-first-use) says (in a page, set `__RIFTY_ASSETS_URL` there, before the first call). The read is synchronous, so the first call throws by name where the browser allows none: a service worker, a page being left (`pagehide`: use each once earlier), `Permissions-Policy: sync-xhr=()`. In Vitest's `jsdom` environment a package that Vite transforms (`server.deps.inline`, a workspace link) looks for them at `http://localhost:3000`: set `__RIFTY_ASSETS_URL` to the `file:` URL of its `dist`.
- `detectCapabilities()` — checks for cross-origin isolation, SAB, OPFS sync handle, etc.
- `@riftydev/runtime-js/builtins/child_process` straight in a Node process needs no `installNodeProcessShim()`: without one the host's children see its OS pid as their `process.ppid` (as in Node), with one the shim's `pid`. When the process table's count reaches a small OS pid (a container, a pid namespace), a host that starts its processes with `child_process` keeps them all, with the shim or without: the table skips that number. Up to 0.15.0 it did not: the child with that number passed for the parent of the host's other children — its end killed them all with `SIGTERM`, and a signal to a `sh` with that number threw `RangeError` in the host, uncaught (`tests/integration/host-pid-collision.test.ts`). Not covered: a host that also starts processes with `globalProcessManager.spawn` of `@riftydev/kernel`. While no `child_process` child of the host is alive, a child of such a process can get the host's number, and the host's next children end with it, `SIGTERM` ([backlog](https://github.com/rifty-labs/rifty/blob/main/docs/backlog/kernel/host-number-below-a-hand-started-process.md)).

## Optional tsconfig discovery

Default resolution and explicit absolute `paths` need no compiler. To discover
nearest tsconfig aliases (JSONC, extends and baseUrl), prepare the compiler first:

```ts
await preloadTsconfigPaths();
const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
```

Unprepared opt-in throws `TSCONFIG_NOT_READY`; failed preload rejects with the
chunk-load cause. With ESM splitting, JavaScript-only boot/eval never downloads
the compiler. Inlining bundlers defer its evaluation, not its transfer.

## Layout

```
src/
├── index.ts            # public API
├── host.ts             # main-thread controller (spawnRuntime)
├── worker-entry.ts     # Worker entry point: its list of builtin groups, then the boot
├── runtime-worker.ts   # the boot (startRuntimeWorker), for an entry with its own list
├── worker-realm.ts     # what a kernel worker sets up before its program
├── builtins/groups/    # what an entry can list (ADR-0616)
├── worker-fs-rpc.ts    # Worker-owned VFS read/write RPC
├── protocol.ts         # message types between host and worker
├── env/
│   └── capabilities.ts
├── repl/
│   └── eval.ts
└── module-loader/
    ├── index.ts        # createModuleLoader
    ├── resolver.ts     # Node algorithm (CJS + ESM)
    ├── registry.ts     # module registry + live bindings
    ├── cjs.ts          # CJS loader
    ├── esm.ts          # ESM transform + loader
    └── interop.ts      # CJS↔ESM bridges
```
