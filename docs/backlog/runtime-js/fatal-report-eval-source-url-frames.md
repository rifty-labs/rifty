---
area: runtime-js
status: draft
title: "The report of an uncaught error keeps the frames of `eval` code named by its own `//# sourceURL=`"
created: 2026-12-31
why: The report tells rifty's frames by the shape of their address in the finished `stack` text, so a program's `eval`, `Function` or `vm` code named by a URL loses its frames there; Node prints them
sources: [docs/public/compat/process.md, docs/adr/runtime-js/0450-project-vm-script-offsets-through-one-owned-stack-hook.md]
code: [packages/runtime-js/src/builtins/fatal-report.ts, packages/runtime-js/src/builtins/vm/callsite-projection.ts, packages/runtime-js/src/internal/error-stack-hook.ts]
---

## Context

Review of PR #2174 (F10), 2026-12-31. `node main.cjs`, Node v24.16.0 against the parity runner's `child-worker`
kind (a `node` child on a kernel Worker), linux-x64; the PR's head `6eeb108611` and main `4415a98efa` print the same:

```js
(0, eval)("function lib() { throw new TypeError('bad') }\nlib()\n//# sourceURL=https://cdn.example.test/lib.js");
```

```
Node                                                  rifty
https://cdn.example.test/lib.js:1
function lib() { throw new TypeError('bad') }
                 ^
TypeError: bad                                        TypeError: bad
    at lib (https://cdn.example.test/lib.js:1:24)
    at eval (https://cdn.example.test/lib.js:2:1)
    at eval (<anonymous>)                                 at eval (<anonymous>)
    at Object.<anonymous> (<root>/main.cjs:1:10)          at Object.<anonymous> (<root>/main.cjs:1:10)
```

Node's `node:internal/…` frames and the trailer left out. The place above the error is a gap of its own, declared for all `eval`,
`Function` and `vm` code (compat process.md "Fatal error stderr bytes").

| Name of the code | frames in rifty's report |
|---|---|
| `https:`, `http:`, `blob:https:`, `webpack-internal:`, `file:///app/gen.js`, `/app/gen.js` (no such file) | dropped |
| `gen.js` | kept, as Node |
| a function of such text called from a timer; a rejection in `Function` text; `--enable-source-maps` | dropped (`https:` measured) |
| `vm.runInThisContext(text, { filename: 'https://…' })` | dropped |

Caught, the same error has the frames in `error.stack` and `console.error` as in Node since PR #2174 (before,
of an `http(s):` or `blob:` name: `node:internal/rifty`).

Cause: `frameKind` reads text. `RUNTIME_LOCATION` takes any `<scheme>://` and `blob:` for a served file of rifty's;
a `file:` or absolute path is the program's if the guest file system has it or a source map names it.

Why the test of `callsite-projection.ts` (`fileOf`: a frame of `eval` code is not rifty's) does not close it:

- `isEval()` belongs to a CallSite; the report has the text alone, where `lib (https://…)` reads as a frame of
  rifty's served bundle does.
- Taking the addresses out of `RUNTIME_LOCATION` would show rifty's files (read, not run). The projection names them `node:internal/rifty`,
  but not for every program: after `Object.defineProperty(Error, 'prepareStackTrace', { value: hook, writable: false })`,
  the name computed, the hook gets V8's own CallSites, and in Chromium (Workbench terminal) `error.stack` has
  `at callNoting (http://localhost:<port>/published-workers/chunk-….js:10:5120)` (run). Only `RUNTIME_LOCATION` keeps these
  out of the report today.
- A `vm` script is not `eval` code for the projection, and `/app/gen.js` falls to the file system check.

Dedup 2026-12-31: `docs/backlog` for `RUNTIME_LOCATION`, «fatal report», `sourceURL`
(`fatal-report-direct-eval-call-position`, `new-function-eval-origin`: the origin of a kept frame;
`loader-guest-source-url-override`: a module's own name); `docs/process/traps.md`; `docs/adr/README.md` §Declined
concepts: no item on dropped frames.

Owner: runtime-js (fatal report). Trigger: a program or agent misled by a report without the frame that threw, or the
next change to the fatal report's frames.

## Question

What tells the report whose a frame is: whether the text went through the projection, or the CallSites themselves?

## Challenge

challenge: 2026-12-31 — finding capture; no premise critic (README §Challenge)
