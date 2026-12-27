# zlib-engine (ADR-0573, ADR-0692)

Node v24.16.0's `deps/zlib` as `zlib.wasm`, its `deps/brotli` as `brotli.wasm`, and a port of Node's native zlib handles over them.
Browser `builtins/zlib.ts` (`from-file.ts`) and isolate `node-streams.ts` bind it to each process’s stream core.
The isolate URL engine also uses its compiled module (ADR-0590). See `zlib-engine-host-bindings-only`.
`./zlib-engine` is a source-only subpath, dropped from the published `exports`.

- `zlib.ts`, `brotli.ts` and what they import (`wasm-engine.ts`, `context.ts`, `brotli-context.ts`, `caller-memory.ts`, `checks.ts`) — in browsers the JS of each `.wasm`'s own section, `rifty:zlib` and `rifty:brotli`, read with it (ADR-0640; after an edit: `pnpm zlib-wasm:js`); the isolate guest bundles them (`engine.ts`).
- `wasm-engine.ts` — one wasm instance of each module per process; checked `malloc` (0 → `RangeError`), fresh views after every call.
- `context.ts` — `node_zlib.cc` ZlibContext (one z_stream).
- `brotli-context.ts` — BrotliEncoderContext and BrotliDecoderContext: the codec state is made at `init`, so the file loads there.
- `caller-memory.ts` — what both contexts do with the caller's buffers (the memory model below).
- `checks.ts` — what a call checks before a file is read. `realm.ts` — the built-ins the engines take at load, before a program's.
- `handle.ts` — `node_zlib.cc` CompressionStream as `binding.Zlib`, `BrotliEncoder` and `BrotliDecoder` over those contexts, `binding.crc32`, and the turns one-shot Brotli calls take. A `FinalizationRegistry` frees dropped handles using only the engine and wasm allocation data (`tests/zlib-engine/{dropped-handles,process-state}.test.ts`).
  Memory model (ADR-0573 §1): input snapshotted when a write is called, output copied into the
  caller's `out` when it ends, nothing kept between calls but one operation's unconsumed input —
  where Node uses the caller's memory live (one declared class; pinned where Node's side is
  deterministic). A failed allocation is `onerror('insufficient memory', Z_MEM_ERROR)`; a buffer
  transferred away before the call reads as length 0, as Node (every caller buffer enters through
  `nodeBytes`); where `off + len > 0` (Node aborts)
  it is `onerror('stream error', Z_STREAM_ERROR)`; an internal failure is a loud exception.
- `wasm-bytes.ts` — the committed module's bytes from base64, and the module compiled once per realm (`zlibModule`), shared with the isolate guest's URL engine (ADR-0590); captured intrinsics only.
- `from-file.ts` — the browser's binding: each file read by the first operation that needs it (ADR-0640). `index.ts` — the isolate guest's: `zlib.wasm` inline, `brotli.wasm` from the caller.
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
- After a new `brotli.wasm`: `node tools/publishing/brotli-matrix.mjs`, every case against this Node (about a minute); CI runs a sample (`tests/zlib-engine/brotli.test.ts`).
- Download cache `~/.cache/rifty-zlib-wasm` (`--cache DIR`): every archive's sha256 is checked
  on each run before use; the unpacked trees (`x/<sha>/.done`) are trusted as written. CI caches
  only `dl/` and unpacks fresh, so its rebuild never reads a stale tree; locally, delete `x/` after
  editing anything under it.
