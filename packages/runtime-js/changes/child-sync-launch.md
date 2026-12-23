### Added

- `spawnSync`, `execFileSync` and `execSync` run every program the asynchronous forms run (`git`, `sh -c` lines, `PATH` and `.bin` files, `node` with any flags) in the cross-origin isolated Workbench, with Node's result, error fields, `input`, `stdio`, `timeout`, `maxBuffer` and `killSignal`. Before, only `execSync('node file')` and `spawnSync(node, …, { stdio: 'inherit' })` worked.
- esbuild's `buildSync`, `transformSync`, `formatMessagesSync` and `analyzeMetafileSync` work with `ESBUILD_WORKER_THREADS=0`.

### Changed

- `@riftydev/runtime-js/ipc/exec-sync-handler`: `installRuntimeJsExecSyncHandler(dispatcher, startNode?)` takes the function that starts a `node` Worker, no longer a file resolver.

### Fixed

- A failed `execSync` throws Node's error (`Command failed: …`, `status`, `signal`, `stdout`, `stderr`), not `ECHILDFAILED`.
- `execSync` with `stdio: 'ignore'` or `'inherit'` returns `null`; inherited output reaches the terminal as it comes.
