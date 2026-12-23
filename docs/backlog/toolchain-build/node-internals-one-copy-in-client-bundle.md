---
area: toolchain-build
status: draft
title: The client bundle carries Node's internal/errors, validators and util three times
created: 2026-12-23
why: 7.5 KB gzip of the generic start bundle are the second and third copies; after zlib.wasm it is the next cut that changes nothing a program sees
sources: [docs/adr/runtime-js/0640-files-a-program-s-first-use-reads-one-reader-one-place-one-override.md]
code: [tools/publishing/node-sources.mjs, packages/io/src/events/generated/node-events.js, packages/runtime-js/src/builtins/perf/generated/node-perf.js, packages/runtime-js/src/builtins/readline/generated/node-readline.js]
---

## Context

Measured 2026-12-23 on main ba2779f46 + #1015, #1024, #1026, #1042 (generic bundle from source,
esbuild minify, gzip per chunk): `node-events`, `node-perf` and `node-readline` each inline
`lib/internal/{errors,validators,util,assert}.js`. All copies together 11 KB gzip, the second and
third 7.5 KB. The file `node-crypto.wasm` holds a fourth, outside the start bundle.

## Question

Can the generated units take one shared evaluation of these four files (one `internalBinding`, one
`primordials`), and does each unit's binding stub then see what it sees today? Error classes with one
identity across units is what Node has; `hideStackFrames` and lazy requires inside `errors.js` are
where the units' stubs differ. Overlaps `node-source-generators-one-pipeline` (one `primordials` per
realm).

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic (README §Challenge)
