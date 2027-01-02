---
area: shell
status: draft
title: Without COI a program can hide the end of its line, or the gap's `feature`, from rifty
created: 2027-01-02
why: a gap ends the line and is given to the caller with its `feature`; rifty knows both by `Error` and `instanceof`, which a program in the same realm may have replaced
user_story: As an embedder whose agent runs `node tool.js || fallback`, I want a gap to stop the line and to name its feature, but after a program whose `Error[Symbol.hasInstance]` denies rifty's errors the fallback runs, and after one that put its own class in place of `Error` the result has no `feature`
sources: [docs/public/compat/process.md, docs/adr/shell/0330-lifecycle-failures-remain-exceptional-through-shell.md, PR #2279]
code: [packages/shell/src/lifecycle-error.ts, packages/shell/src/shell.ts, packages/workbench/src/workers/no-coi-project-command.ts, tests/no-coi/no-coi-gap-replaced-built-ins.spec.ts]
---

## Context

Chromium without COI, `main` ed02364895. `a.js` replaces the built-in, then constructs a `worker_threads.Worker` with an option Node refuses too: the
gap. The line is `node a.js || echo after > after`; without the replacement it ends `failed` with the gap and `after` is not written.

| Replaced | The command's end | `after` |
|---|---|---|
| `Error[Symbol.hasInstance]`, by `this === Error && Error.isError(error)` | `failed`, `worker_threads.Worker` | written |
| `Error`, by `class extends Error {}` | `failed`, `error.name` `Error`, no `feature` | not written |

- `isShellCommandLifecycleFailure` (`lifecycle-error.ts`) asks `instanceof ShellCommandLifecycleError`, which inherits
  `Error[Symbol.hasInstance]`; `shell.ts` takes what it does not know for a command's ordinary failure, exit 1.
- `serializeError` (`no-coi-project-command.ts`) asks `instanceof Error` of the realm's present `Error`; what is none is told as
  `{ name: 'Error', message }`.
- `declaredGapCause` beside them asks neither: `isNativeError` and the saved `isPrototypeOf`.

The first in an install script of an optional package: the installer takes the gap for the script's failure, `npm install` ends `failed` over a
finished install, and the line goes on (`npm-client/optional-script-gap-undoes-install`, case 4).

Pinned: `no-coi-gap-replaced-built-ins.spec.ts`, a row for each. One that is red has what the line without the replacement has: drop its words of
compat and its row here; the item goes with the last. The realm the programs share is `distribution/no-coi-node-process-realm`; what rifty's own
code reads after a program elsewhere, `runtime-js/post-guest-paths-use-replaceable-intrinsics` (the drain, `exit` and `fs` paths).
