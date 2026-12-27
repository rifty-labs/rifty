# ADR 0692: Brotli of node:zlib is Node's own codec, in a file the first stream reads

Status: Accepted (manager's decision, by the user's delegation)
Date: 2026-12-27

> TL;DR: `brotli.wasm`, built from Node v24.16.0's `deps/brotli`, computes `node:zlib`'s Brotli on every
> host under a port of Node's own handles. No bundle holds it: a program's first Brotli stream reads the
> file, in the isolate over the bridge's new `asset(name)`.

Supersedes ADR-0573 §7 for Brotli (the manager lifted the deferral); zstd stays loud.

## Context

Every Brotli member threw. Programs that never name Brotli met it: Express with `compression`,
@fastify/compress and koa-compress answered 500 to a browser's `accept-encoding`; got, axios, node-fetch and
superagent could not read a `br` answer; vite-plugin-compression2, compression-webpack-plugin and size-limit
failed; vite-plugin-compression exited 0 with a `.br` of 6916 B where Node writes 665.

## Decision

1. One module, encoder and decoder, `-Oz`: 453 647 B, 165 KB gzip. Same pipeline, pins and checks as
   `zlib.wasm` (`tools/publishing/generate-zlib-wasm.mjs`). `-O2` is 14 KB larger with the same bytes. The
   decoder alone is 77 KB gzip: two files would add a second asset to every host for clients that only
   read.
2. A file on every host. Browsers: the reader of ADR-0640. Isolate: `HostFunctions.asset(name)` returns the
   bytes of a file on a closed list, compared by name and never made into a path. `createHostBridge` reads
   it beside its own module, so an embedder adds nothing. Inline base64 would put 165 KB gzip into every
   guest bundle.
3. The handles are Node's `CompressionStream` template over two contexts (`context.ts`, `brotli-context.ts`)
   with one memory model (ADR-0573 §1). Unlike zlib's, Brotli's `init` makes the codec state, so the file is
   read where the stream is made.
4. One-shot async calls (`brotliCompress`, `brotliDecompress`) work one at a time in the order of the calls.
   100 calls of 200 KB at quality 5 side by side took 1049 MiB of a memory that never shrinks; in turns they
   hold one state. The line orders single writes and nothing holds it between them, so a stream that waits
   for its input or its reader delays nobody. Streams do not enter it: a call's next write goes first
   there, so a stream with much to write would hold every other call to its end.
   A one-shot is told by its stream's `cb`, which only `lib/zlib.js`'s `zlibBuffer` sets.
5. Quality 10 or 11 with a window of 2^28 bytes or more is a `NotImplementedError` where the stream is made.
   The encoder wants 8 bytes a position in one piece: 2 GiB at 2^28 fails, and at 2^29 the size wraps to 0
   and it writes over its own memory. Such streams decompress. Not refused: 2^30 at quality 3 to 9, which
   works for an input of one block (16 to 256 KB) and wants 2 GiB in one piece after it; where the memory
   has none, it fails by point 6.
6. An allocation that fails: the encoder's `ERR_BROTLI_COMPRESSION_FAILED`, the decoder's own
   `ERR__ERROR_ALLOC_RING_BUFFER_1`. Node has no answer to copy: its encoder ends the process (`exit(1)`,
   seen by failing its 128 MiB allocation). The encoder loses a failure of its ring buffer: the input
   counts as read and the call ends well with an empty stream. So the module exports one function of ours
   that reads the state's own out-of-memory mark, checked after every call.

## Consequences

- (+) Bytes, chunks and errors equal Node's in 6143 of 6143 cases (`tools/publishing/brotli-matrix.mjs`,
  linux-x64); CI runs a sample; Node's own 8 Brotli test files pass over the handle.
- (−) wasm32's 4 GiB bounds the default streams open at once in a process, by what each wrote: 97 at two
  portions of 100 KB, 68 at 9 MB, 125 only at one small portion (33 MiB of address space each, about
  3.5 MiB touched). The next one fails, the others go on. Node has no such limit.
- (−) Small one-shots do not overtake large ones, as they do in Node's pool.
- (−) Compressing 1 MiB, Node → rifty, ms, single runs: quality 4 11 → 24, 5 16 → 30, 9 45 → 55, 11
  1134 → 1151; decompressing 2.2 → 2.1.
- (−) A host that copies files by hand serves one more.

## Alternatives

- `brotli-wasm` and the `brotli-compress` of ADR-0546: another build, no flush, dictionary or Node errors.
- The browser's `DecompressionStream`: no Brotli encoder, asynchronous.
- A call to the embedder's own `node:zlib` (isolate): bytes and memory of the embedder's process.
- A line that a one-shot holds from its first write to its end: simpler, and a one-shot whose reader never
  comes would stop every other.

## Decisions

- 2026-12-27 — point 5, the window of 2^30 at quality 3 to 9: it did not lack memory. The allocator does not grow by 2 GiB
  or more at once, so in a new process an input over one block failed, and after a small call it passed. The
  module's `malloc` now grows in two steps of 1 GiB before such a request (two: the first may take a free
  piece; not after it: a retry fails too): Node's bytes.
  In the module, not in the handle: no start bundle grows. One such stream fits at a time; a second one fails
  by point 6.
- 2026-12-27 — point 6 names the codes of a write only. Where the stream is made, its dictionary included:
  `ERR_ZLIB_INITIALIZATION_FAILED`. The decoder has one code for each of its
  allocations: `ERR__ERROR_ALLOC_RING_BUFFER_1` and `_2`, `ERR__ERROR_ALLOC_TREE_GROUPS`,
  `ERR__ERROR_ALLOC_BLOCK_TYPE_TREES`, `ERR__ERROR_ALLOC_CONTEXT_MODES`, `ERR__ERROR_ALLOC_CONTEXT_MAP`.
