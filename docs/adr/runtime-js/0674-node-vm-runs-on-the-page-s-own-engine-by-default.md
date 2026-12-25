# ADR 0674: node:vm runs on the page's own engine by default

Status: Accepted
Date: 2026-12-25

User, 2026-12-25: «ок» to the new engine as `node:vm`'s default, QuickJS kept as a setting.

> TL;DR: the engine of ADR-0654 becomes the default in every tier and is called `host`; QuickJS stays, selected by
> `vmEngine: 'quickjs'` or `__RIFTY_VM_ENGINE=quickjs`.

## Context

Two engines run `node:vm` contexts. QuickJS (default outside the no-COI toolchain, ADR-0142) is a separate realm behind
a membrane; the other runs context code in the page's own engine (ADR-0654) and shares the built-in classes.
Measured 2026-12-24 against Node v24.16.0:

| | page's engine | QuickJS |
|---|---|---|
| 86 short `vm` scripts as Node | 78 | 54 |
| The 36 `vm/` parity cases not written for the page's engine | 23 | 36 |
| jest 29.7.0 in Chromium | as Node | every file fails |
| Isolate guest | works | no context: the engine is not loaded there |
| Read before the program | nothing (11 KB gzipped at the first context) | 503 KB of WASM |

## Decision

1. Default everywhere: the page's own engine. Supersedes ADR-0142 D1's default and ADR-0383's exception for one tier.
2. Its name is `host`, not `rewrite` (how it works, and the old engine) nor `v8` (Firefox runs it too). `rewrite` is no
   alias. Any other name is a `TypeError` that names both: the option before a Worker starts, the variable at the first
   `vm.Script` or context (under an option too), so a program without them still runs.
3. QuickJS stays, for programs that need separate built-in classes; in the no-COI toolchain by the option only (it
   wins over the variable, as before). It loads before a program that selected it; a
   program that sets the variable itself, after its start, finds it not loaded, as in the no-COI tier today.
4. No stderr line, whoever chose the engine (replaces ADR-0654's point 6): programs and tests compare stderr, and Node
   prints nothing. The shared classes are declared in compat, the README and here; telemetry still counts the runs.
5. 29 of the 44 `vm/` parity cases run on the default. 13 select `quickjs` because they differ on `host`: 12 by the
   shared classes, `vm/quickjs-global-object` by one descriptor (`configurable` of a declared `var` without a value,
   compat ❌). `quickjs-is-proxy` and `quickjs-membrane` repeat on QuickJS cases that run on the default too.
6. QuickJS's code and WASM are read by no tier until selected (the packed proof reads every entry's boot graph).
   The generic worker boots on 459316 B of gzipped JS (was 483533) and without the WASM.

## Consequences

- (+) jest, jsdom, happy-dom and code that changes the host's objects work with no setting; the isolate has contexts.
- (−) `vm.runInNewContext('[]') instanceof Array` is `true` (Node `false`).
- (−) A prototype patched in one jest test file is patched in the next file of the same worker process, and in jest itself.
- (−) Nothing tells a program's author at run time that the built-in classes are shared.
