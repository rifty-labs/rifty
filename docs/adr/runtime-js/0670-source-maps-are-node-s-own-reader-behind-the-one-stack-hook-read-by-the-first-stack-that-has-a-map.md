# ADR 0670: Source maps are Node's own reader, behind the one stack hook, read by the first stack that has a map

Status: Accepted
Date: 2026-12-26

> TL;DR: `--enable-source-maps`, `process.setSourceMapsEnabled` and `module.setSourceMapsSupport` map
> stacks as Node v24.16.0 does, with Node's `lib/internal/source_map`. It is a 7.5 KB (gzip) file that the first
> stack with a map reads.

## Context

`node --enable-source-maps dist/main` is how built servers start (Nest, tsup and esbuild bundles), and tsx turns
maps on for every program it runs. rifty said on stderr that it maps nothing and printed the built file's lines.

## Decision

1. `source_map.js`, `source_map_cache.js`, `source_map_cache_map.js` and `prepare_stack_trace.js` are Node's, whole
   and unedited, printed by the conveyor of ADR-0574/0580 (`generate-node-source-map.mjs`) into
   `node-source-map.js`. rifty's side of them (their bindings) is printed after them from
   `source-maps/node-source-map.ts`, which imports no value. The isolate guest carries the text (ADR-0640).
2. The start carries the switch (Node's checks and frozen support object) and a list. A module that loads
   while maps are on and has a `sourceMappingURL` comment (as V8 reads it, `mapping-url.ts`) adds its name,
   text and the support of that moment, a later load of a file in place of the one before; a CommonJS module
   takes its text with it when it is let go, as Node's cache. The first stack with a frame of such a file,
   `findSourceMap` or `SourceMap` reads Node's file, then every listed map under its own support:
   `node_modules` left out, or maps turned off later, come out as in Node, which reads a map at the load. A
   program that fails nowhere reads neither. A map URL Node throws on at the load is read there. The cost: a
   file with the comment above its last line is parsed once more at its load; a map file that changes in
   between is not the one Node read.
3. A read of `.stack` does not throw. Where the file cannot be read the stack stays the built file's and a
   warning says why, once a program, and no later stack tries again; `findSourceMap` and `new SourceMap` throw it.
4. No second hook. Node's own switch, `setInternalPrepareStackTrace`, sets the formatter that the realm's default
   (ADR-0581) calls. A guest's hook still gets the built file's CallSites, as in Node.
5. A map counts from the file's own lines and columns, which ADR-0683 gives to frames of both kinds of module: tsx
   and minifiers write a file on one line. An ES module's map is kept under its URL, a CommonJS module's under its path.
6. One record per realm (`worker-globals.ts` `sourceMaps`): a program that starts in a reused realm gets its own
   choice and a reader of its own: none of the maps before it.
7. `module.SourceMap` is a class with Node's named members (not `Symbol(kMappings)`) that is there before the
   file is; Node's instance is behind each.
8. The isolate's fatal report keeps a frame whose place a kept map names: its file (`src/`, `webpack://`) is
   often not there.

Rejected: `source-map-support` or a decoder of our own (other texts than Node's, a second reader of `err.stack`);
the reader in the start bundle, or read when maps are turned on (tsx turns them on always).

## Consequences

- An embedder that copies the runtime's files copies one more.
- Left out, in compat modules.md "Source maps": code given to `eval` and `Function`, the source line above
  a fatal report. `util.getCallSites`, whose `sourceMap` option reads the same maps, is absent whole.

## Corrections

- 2026-12-28 — §Consequences: `util.getCallSites` is there and reads the same maps (compat modules.md).
