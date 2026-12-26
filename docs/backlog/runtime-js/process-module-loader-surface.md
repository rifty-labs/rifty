---
area: runtime-js
status: draft
title: process/module/loader gaps (warning files, SourceMap, data import)
created: 2026-06-20
why: Warning-file output and loader/source-map APIs remain incomplete over existing process/VFS/loader primitives.
user_story: As a Node CLI author, I want warning files and loader APIs to behave like Node, but those paths still have explicit gaps.
sources: [docs/research/node-parity-gaps-unbacklogged-2026-06-20.md §6, docs/adr/runtime-js/0026-*]
code: [packages/runtime-js/src/builtins/process.ts, packages/runtime-js/src/builtins/module.ts, packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/module-loader/resolver.ts, packages/net/src/sqlite/engine.ts]
---

## Context

Self-contained process/module/loader methods absent. Each = pure-JS over existing primitives:

| feature (+since) | real path | anchor |
|---|---|---|
| Warning-file redirection | formatted warnings append to the configured file | process-warnings.ts |
| `module.SourceMap` + `findSourceMap(p)` v13.7 | surface class (`.payload`/`.findEntry`/`.findOrigin`) over a decoder of its own (none since ADR-0680) | — |
| mapped stack traces under `process.setSourceMapsEnabled(true)`/`--enable-source-maps` (the switch exists, `[RIFTY_SOURCE_MAPS]` says that nothing is mapped); `module.getSourceMapsSupport()`/`setSourceMapsSupport()` v23 | the switch the default stack hook reads | builtins/process-source-maps.ts, internal/error-stack-hook.ts |
| `data:` URL ESM import v12.10 | parse mediatype, `;base64`→atob else %-decode+TextDecoder, route executeEsm; no network; frees pnpm 11.29.1's `pnpm dlx`/`pnpx`, which give every bin `NODE_OPTIONS=--import=data:…` | resolver.ts:129 |

2026-10-20 — ADR-0541 adds ordinary `emitWarning`: string/Error overloads,
nextTick warning events and default stderr. Undici's lowercase `patch`
constructor warning requires it; live-Node browser cases cover it. No generic
dedupe: undici owns its once-only PATCH warning.

Remaining warning-file gap: `NODE_REDIRECT_WARNINGS` reaches
`NotImplementedError('process.emitWarning.redirect')` in the default sink.
Owner: runtime-js; trigger: a caller needs persisted warning diagnostics.
Outside the Node Fetch goal's accepted scenarios. Dedup: this existing surface
item owns warning delivery; no matching goal/trap/declined redirection item.
Node 24.16.0 probe: `node --redirect-warnings=/tmp/rifty-fetch-warning-redirect-proof.log -e "process.emitWarning('redirect-proof', {code:'FETCH-REDIRECT'})"`
exits 0; the file contains `[FETCH-REDIRECT] Warning: redirect-proof`.

2026-11-24 — `require('module').builtinModules` lacks 23 of Node v24.16.0's names (isolate guest
`runCode` vs live `node -e`): `_http_agent`, `_http_client`, `_http_common`, `_http_incoming`,
`_http_outgoing`, `_http_server`, `_stream_duplex`, `_stream_passthrough`, `_stream_readable`,
`_stream_transform`, `_stream_wrap`, `_stream_writable`, `_tls_common`, `_tls_wrap`, `domain`,
`inspector/promises`, `path/win32`, `readline/promises`, `trace_events`, `node:sea`, `node:sqlite`,
`node:test`, `node:test/reporters`; no extras. A package that filters `builtinModules` to decide
what to externalize or shim sees a different set (found by unit
`distribution/isolate-host-egress-modules-load`).

2026-11-24 — `require` of the same names (PR #438 external review, reproduced: isolate `runCode`
requiring each of Node v24.16.0's 72 `builtinModules`, the four `node:`-only names among them;
Node loads all 72): the 19 unprefixed ones fail `MODULE_NOT_FOUND` `Cannot find module '<name>'`
(no named gap: they look like a missing package), the four `node:`-only ones `MODULE_NOT_FOUND`
`Built-in 'node:<name>' is not implemented`. The registry is shared, so every host by source (browser
hosts not run). Declared in compat `isolate-host.md`.

2026-12-17 — With `node:sqlite` registered, bare `require('sqlite')` silently shadows an installed
`sqlite` package (`packages/net/src/sqlite/register-builtins.ts` registers `'sqlite'` and
`packages/io/src/builtin-registry.ts` accepts both spellings). Owner: runtime-js; trigger: next
builtin resolution change. Existing on `main`. Repro from repo root on Node v24.16.0 (Node outputs
`false true function`, rifty outputs `true false function`):
```sh
node --import tsx --input-type=module <<'JS'
import { runCase } from './tools/node-parity-runner/src/run-case.ts';
console.log(await runCase('sqlite-bare',{kind:'sqlite',setup:{files:{'node_modules/sqlite/index.js':'module.exports = "package"'}},code:`console.log(require('node:module').isBuiltin('sqlite'),require('sqlite') === 'package',typeof require('node:sqlite').DatabaseSync)`}));
process.exit(0);
JS
```
2026-12-25 — source maps (branch `t3/source-maps`), to measure before it lands: the start of
`next dev --webpack` with maps on against off; Next turns them on itself, and each `.map` is a synchronous read.

2026-12-19 (PR #936 review, Node v24.16.0: `isBuiltin('sqlite')` false, `builtinModules` has only
`node:sqlite`): `sqliteAbsent` (ADR-0621, `packages/io/src/absent-builtins.ts`) mirrors the composed
group's keys, so an entry listing it claims bare `sqlite` too; one fix covers both.

2026-10-25 — salvaged from PR #158 (`plain-esm-inline-source-map-fidelity`,
not kept as its own item): Node 24.16.0 applies inline maps only with
`--enable-source-maps`/`setSourceMapsEnabled(true)` — a generated `.mjs`/`.cjs`
frame becomes `(<dir>/orig/src.ts:10:5)`, `sourceRoot` honoured; flag off it
stays the generated file, as rifty does. So the residual is enabled mode, owned
here: when it lands, read the inline maps of plain JS and
CommonJS, keep `sources`/`sourceRoot` and name the frame by its source. Today `--enable-source-maps` (ADR-0632) and `process.setSourceMapsEnabled(true)`
run the program and say on stderr that traces are not mapped.

2026-12-25 — closing criterion of mapped stacks, tsx 4.23.16 (it minifies a file to one line and turns
maps on) with `node --import tsx app.ts`, `npx tsx app.ts` and mocha's `--import=tsx`. Node v24.16.0
against rifty now:

| program | Node | rifty |
|---|---|---|
| `app.ts` calls `greet(user)`, which throws | `at greet (lib/greet.ts:7:15)`, `at <anonymous> (app.ts:13:1)` | `greet.ts:6:148`, `app.ts:6:144` |
| a failing `assert.equal` in `a.test.ts` | `at Context.<anonymous> (a.test.ts:10:12)` | `a.test.ts:2:882` |

Node also prints the source line above the error (`lib/greet.ts:7`, the text, a caret); a program's own
`Error.prepareStackTrace` and `source-map-support` keep working beside it; without the switch stacks do
not change. The warning goes when this holds.

EXCLUDE `import.meta.resolve` — owned by `runtime-js/import-meta-resolve-node-results` (Node's absent-file URL, non-`file:` parent errors) and ADR-0449 (parent argument). `file://` import is shipped and covered in `tests/conformance/modules/resolver.test.ts`.

## Options or Next

Per-feature promotable, parity-first. Warning-file output remains a draft;
other frontiers: SourceMap controls, data imports.

## Reversibility

REVERSIBLE — recorded here.
