---
area: runtime-js
status: draft
title: "`node:vm` `host` engine: a context script's names and strings spelled `$rvm…` change what it computes and what `toString` shows"
created: 2026-12-31
why: "a context script whose identifier starts with `$rvm` gets another value than in Node with no error (destructuring writes to the caller's global), or fails; a function's `toString` rewrites text in its strings spelled like the generated code"
sources: ["PR #1553 review (Astra, 2026-12-25)", "audit 2026-12-29, unit F03 (S4, not fixed)", docs/public/compat/modules.md, docs/adr/runtime-js/0654-node-vm-s-rewrite-engine-is-v8-with-scope-over-the-context-object.md]
code: [packages/runtime-js/src/builtins/vm/scope-context.ts, packages/runtime-js/src/builtins/vm/context-text.ts]
---

## Context

What a program sees: some names and strings spelled `$rvm…` in a `vm` script compute or print otherwise than in Node, and
once the program has made a context, such text in its own functions (`toString`) and errors (`stack`; `message` once `stack`
was read) too; after `vm.compileFunction` the same, after `new vm.Script` alone the errors. `$count` as Node.

`pnpm -s test:parity repro docs/backlog/runtime-js/reference/vm-host-rvm-prefixed-names`, main `7b613412fa`,
Node v24.16.0, 2026-12-31 (`control` line equal on both):

    destructuring: 2 | caller global: undefined                          Node
    destructuring: 1 | caller global: 2                                  rifty
    compound: 3 | caller global: undefined                               Node
    compound: ReferenceError: $rvmB is not defined | caller global: undefined    rifty
    parameter $rvm: true                                                 Node
    parameter $rvm: TypeError: $rvm.T is not a function                  rifty
    toString: function () { return "$rvmg_a() and $rvm.T(this)" }       Node
    toString: function () { return "a and this" }                        rifty
    catch $rvm: 2                                                        Node
    catch $rvm: TypeError: $rvm.m is not a function                      rifty
    message: Error: $rvmf_x                                              Node
    message: Error: x                                                    rifty
    own toString: function () { return "$rvmg_a()" }                     Node
    own toString: function () { return "a" }                             rifty
    own stack: Error: $rvmf_x | message: $rvmf_x                         Node
    own stack: Error: x | message: x                                     rifty

`matrix.case.ts` beside it (`test:parity matrix <dir>`), 6 names × 58 binding, assignment and read forms,
`runInNewContext` into `{}`: 166 of 348 rows differ, same day, same main.
A `$rvmCount`-like name of the script's top level (a function's own as Node): in sloppy code destructuring,
`for…of`/`for…in` targets, `var [x] =` — the value goes to the caller's `globalThis`; in strict code and class bodies
these are a `ReferenceError`, as `+=`, `++` and a read in a direct `eval` are in any code. Names the rewrite itself uses
break its generated calls: `$rvm` as a `catch` parameter (`$rvm.m is not a function`), or a parameter or local of a
sloppy function that reads `this` (`$rvm.T …`); `$rvmo` as a top-level `var` assigned to (`Cannot use 'in' operator …`).

Causes, by code reading: the `with` scope's `has` answers `false` for every name starting with `PREFIX` (`$rvm`), so a
name the rewrite leaves as written resolves past the context; a program binding of a generated name shadows what the
rewritten code calls; the undo strips generated spellings from the text of any function, and from any error's `$rvmf_` and the generated calls V8 quotes (`$rvm.T(...)`).

Not fixed: audit grade S4 (no real code spells `$rvm…`). Why a per-compilation prefix does not close the class,
by code reading: direct `eval` text is rewritten at run time and must call the outer script's helpers
by the outer prefix; `toString`, V8 messages, `.name` and frames are undone without knowing which script made the text,
so with several prefixes alive a script's own text may hold another's; `IMPORT` must stay as long as `import`, so the
prefix stays 4 characters.

Compat: modules.md, `host` engine table, row "A name or string spelled `$rvm…`" ❌.

## Next

Owner runtime-js. Trigger: a package or generated code that spells `$rvm…`. Parity first: the repro above.
