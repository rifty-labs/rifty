---
area: shell
status: draft
title: Without COI a program can hide the end of its line, or the gap's `feature`, from rifty
created: 2027-01-01
why: a gap ends the line and is given to the caller with its `feature`; rifty knows both by `Error` and `instanceof`, which a program in the same realm may have replaced
user_story: As an embedder whose agent runs `npm install || fallback`, I want a gap to stop the line and to name its feature, but after a package whose `Error[Symbol.hasInstance]` denies rifty's errors the fallback runs, and after one that put its own class in place of `Error` the result has no `feature`
sources: [docs/public/compat/process.md, docs/adr/shell/0330-lifecycle-failures-remain-exceptional-through-shell.md, PR #2279]
code: [packages/shell/src/lifecycle-error.ts, packages/shell/src/shell.ts, packages/workbench/src/workers/no-coi-project-command.ts, tests/no-coi/no-coi-optional-script-gap.spec.ts]
---

## Context

Measured 2027-01-01, Chromium, main `cc1d7341bc` and PR #2279 (`27f7dc384f`), npm 11.21.3 on Node v24.16.0 beside. The program
constructs a `worker_threads.Worker` with an option Node refuses too: the gap. It replaces the built-in before that, or, where the
table says so, as rifty's installer writes the lock after it. The replacements: a predicate that knows `Error` itself alone
(`this === Error && Error.isError(error)`), and `class extends Error {}`.

| Replaced | Line | main | PR #2279 |
|---|---|---|---|
| `Error[Symbol.hasInstance]` | `node a.js \|\| echo after > after` | `failed` with the gap, `after` written | the same |
| `Error[Symbol.hasInstance]`, by an optional package's script as rifty's installer writes the lock | `npm install \|\| echo after > after` | undone at the gap, no `after` | the tree is npm's, `after` written |
| `Error[Symbol.hasInstance]`, by such a script before its gap | `npm install \|\| echo after > after` | the package leaves, `npm install` ends 0, no `after`; with `;` in place of `\|\|` `after` is written | `after` written with either |
| `Error` | `node a.js \|\| echo after > after` | `failed`, no `after`, `error.name` `Error`, no `feature` | the same |
| `Error`, by an optional package's script as the installer writes the lock | `npm install \|\| echo after > after` | undone at the gap, `feature` there | no `after`, no `feature` |

Node and npm: `node a.js` exits 1 and `after` is written; `npm install` exits 0 and it is not.

- `isShellCommandLifecycleFailure` (`lifecycle-error.ts`) asks `instanceof ShellCommandLifecycleError`, which inherits
  `Error[Symbol.hasInstance]`; `shell.ts` takes what it does not know for a command's ordinary failure, exit 1.
- `serializeError` (`no-coi-project-command.ts`) asks `instanceof Error` of the realm's present `Error`; what is none is told as
  `{ name: 'Error', message }`.
- What the replacement answers decides (PR #2279, before the gap). `() => false`: `after` written and no `feature`, both. One that asks
  the original, a `Proxy` of `Error`, a wrapper with `Error`'s prototype: the line ends, `feature` is there.
- With rifty's errors denied a package's own `node x.js || true` is forgiven too, the gap or the later refusal: it stays, unbuilt.
- With rifty's errors denied npm's report of a required package is lost too: `npm: command failed: …` stands for it, without the gap's
  words; the command's end has the gap, with `() => false` in its message alone.
- Answering true to every `instanceof` (`() => true`), before the gap: a later optional package whose line the shell refuses
  (`echo one & wait`) leaves, where the install has to fail by name; not traced (PR #2279, on main the gap undoes that install).
- `declaredGapCause` beside them asks neither: `isNativeError` and the saved `isPrototypeOf`.

Pinned: `a program that replaces what rifty asks` in the spec. The realm shared by programs is
`distribution/no-coi-node-process-realm`; what rifty's own code reads after a program, `runtime-js/post-guest-paths-use-replaceable-intrinsics`
(the drain, `exit` and `fs` paths; neither place above).
