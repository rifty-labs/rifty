# ADR 0680: TypeScript runs as Node 24 runs it: types stripped by amaro

Status: Accepted
Date: 2026-12-23

> TL;DR: a `.ts`, `.mts` or `.cts` runs on every browser host as `node app.ts` does: the loader strips its
> types with the amaro Node v24.16.0 carries, a file the first `.ts` reads. The loader's `transformSource` and
> `workspace` options are gone, with the source-map remap that served them.

Supersedes ADR-0052 (the `transformSource` hook), ADR-0053 (`.ts`/`.tsx` probed for a specifier without its
extension), ADR-0132 (the `ts-esm` parity kind) and ADR-0136 (stack remap) whole, and ADR-0380 D2–4 (eval
source told apart by the TypeScript compiler). ADR-0316, ADR-0450, ADR-0581
and ADR-0594 §1 keep their rules; the hook and the remap window they mention no longer exist.

## Context

Node 24 strips types by default. In rifty no `.ts` ran in any product: `transformSource` was asynchronous (so
`require` refused), and no host passed one. Next.js 16 with its wasm swc leaves `import './cfg.ts'` in
`next.config.ts` to Node.

## Decision

1. The stripper is amaro 1.1.9 as in Node's `deps/amaro` (swc): same texts, same refusals. `amaro.wasm`
   (2.8 MB, 1 MB gzipped) carries its own JS in a custom section and is read by the reader of ADR-0640. Built
   by `tools/publishing/generate-amaro.mjs` from the pinned npm tarball, whose bytes Node's equal.
2. A file is stripped where Node strips it: in `import`'s load and in `Module.prototype._compile`, by its
   format. `require.extensions` hooks get the text as written; `import` never asks them.
3. Types become spaces: positions are the source's, so no source map and no remap of stacks.
4. No loader option transforms source. A program that needs more than stripping uses what it uses on Node:
   ts-node, Babel, a bundler.
5. `import` misses are Node's (`ERR_MODULE_NOT_FOUND`, `ERR_UNSUPPORTED_DIR_IMPORT`, with `url`): `import
   './cfg'` beside `cfg.ts` fails as on Node.
6. The isolate guest has no file to read: TypeScript there is
   `NotImplementedError('module-loader.typescript')` until its host passes the bytes.

Rejected: TypeScript's own `transpileModule` (3 MB of JS, other refusals, positions move); `esbuild` (accepts
`enum`, needs maps); `ts-blank-space` over the bundled TypeScript (other error codes and texts); amaro inlined
in the worker (1 MB in every start).

## Cost

Node-hosted, median of 9, loaded machine: file read, compile and first strip 32–40 ms (Node's own first strip
34); a 924 KB source 71–123 ms (Node 72–84). wasm memory grows with the largest source and is not given back:
about 40 MB after 1 MB of source, for the life of the program's realm.

## Consequences

- An embedder that copies the runtime's `.wasm` files copies one more.
- The ESM loader no longer waits for anything while it links; the machinery for asynchronous preparation can go.
- `node -e`, `-p` and a stdin program take the same stripper, in Node's order: JavaScript runs as written, a
  text that is none is stripped and tried again, the refusal is printed beside the JavaScript error. The
  bundled TypeScript compiler, which only told such a text from a broken one, serves `tsconfig.json` alone.
- `--experimental-transform-types` moves positions: its text carries amaro's map, as Node's does, and
  `--enable-source-maps`, which it implies, reads it (ADR-0670).
