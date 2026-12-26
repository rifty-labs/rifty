# zlib-engine (ADR-0573)

Node v24.16.0's `deps/zlib` as `zlib.wasm` and a port of Node's native zlib handle over it.
Browser `builtins/zlib.ts` (`from-file.ts`) and isolate `node-streams.ts` bind it to each process’s stream core.
The isolate URL engine also uses its compiled module (ADR-0590). See `zlib-engine-host-bindings-only`.
`./zlib-engine` is a source-only subpath, dropped from the published `exports`.

- `engine.ts`, `context.ts`, `wasm-memory.ts` — in browsers the JS of `zlib.wasm`'s own `rifty:zlib` section, read with it (ADR-0640); the isolate guest bundles them.
- `engine.ts` — one wasm instance per process; checked `malloc` (0 → `RangeError`), fresh views after every call.
- `context.ts` — `node_zlib.cc` ZlibContext (one z_stream).
- `checks.ts` — what a call checks before the file is read. `realm.ts` — the built-ins the engine takes at load, before a program's.
- `handle.ts` — `node_zlib.cc` CompressionStream as `binding.Zlib` over a ZlibContext, and `binding.crc32`. A `FinalizationRegistry` frees dropped handles using only the engine and wasm allocation data (`tests/zlib-engine/{dropped-handles,process-state}.test.ts`).
  Memory model (ADR-0573 §1): input snapshotted when a write is called, output copied into the
  caller's `out` when it ends, nothing kept between calls but one operation's unconsumed input —
  where Node uses the caller's memory live (one declared class; pinned where Node's side is
  deterministic). A failed allocation is `onerror('insufficient memory', Z_MEM_ERROR)`; a buffer
  transferred away before the call reads as length 0, as Node (every caller buffer enters through
  `nodeBytes`); where `off + len > 0` (Node aborts)
  it is `onerror('stream error', Z_STREAM_ERROR)`; an internal failure is a loud exception.
- `wasm-bytes.ts` — the committed module's bytes from base64, and the module compiled once per realm (`zlibModule`), shared with the isolate guest's URL engine (ADR-0590); captured intrinsics only.
- `from-file.ts` — the browser's binding: `zlib.wasm` read by the first operation (ADR-0640). `index.ts` — the isolate guest's, over the inline bytes.
- `generated/` — output of `tools/publishing/generate-zlib-wasm.mjs`; never edit by hand.

## Regenerating

`pnpm zlib-wasm:generate` (Node v24.16.0, darwin-arm64 / linux-x64 / linux-arm64: the hosts
`sources.json` pins a wasi-sdk for; others are refused by name). Pins — URL and sha256 of the Node
tarball, wasi-sdk per host, binaryen — live only in `generated/sources.json`.

- `check:zlib-wasm-drift` (`--check`, no toolchain): the committed module has `sources.json`'s bytes and
  sha256, `zlib.wasm` is it and the section built from the JS here (`pnpm zlib-wasm:js` after an edit to it), `LICENSE` and the test fixtures match their pins. It does not
  rebuild: an edit to `build.*` or `toolchain` in `sources.json` shows only in `--rebuild`.
- `zlib-wasm:rebuild` (`--rebuild`, CI `unit-and-conformance`/`run`): builds in a temp dir and
  requires byte equality with every committed file.
- Download cache `~/.cache/rifty-zlib-wasm` (`--cache DIR`): every archive's sha256 is checked
  on each run before use; the unpacked trees (`x/<sha>/.done`) are trusted as written. CI caches
  only `dl/` and unpacks fresh, so its rebuild never reads a stale tree; locally, delete `x/` after
  editing anything under it.
