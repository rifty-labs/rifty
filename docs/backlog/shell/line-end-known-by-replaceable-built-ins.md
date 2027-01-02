---
area: shell
status: draft
title: Without COI a program can hide the end of its line, or the gap's `feature`, from rifty
created: 2027-01-02
why: a gap ends the line and is given to the caller with its `feature`; rifty knows both by `Error` and `instanceof`, which a program in the same realm may have replaced
user_story: As an embedder whose agent runs `node tool.js || fallback`, I want a gap to stop the line and to name its feature, but after a program whose `Error[Symbol.hasInstance]` denies rifty's errors the fallback runs, and after one that put its own class in place of `Error` the result has no `feature`
sources: [docs/public/compat/process.md, docs/adr/shell/0330-lifecycle-failures-remain-exceptional-through-shell.md, PR #2345]
code: [packages/shell/src/lifecycle-error.ts, packages/shell/src/shell.ts, packages/workbench/src/workers/no-coi-project-command.ts]
---

## Context

Chromium without COI, the no-COI SDK sandbox, `main` 1727b2566e, 11 runs, the same each time. `a.js` is the replacement, then

```js
new (require('node:worker_threads').Worker)('./w.js', { execArgv: ['--invalid-option'] });
```

which is the gap (Node v24.16.0 throws there too, exit 1). `project.run('node a.js || echo after > after')`:

| First in `a.js` | The command's end | `after` |
|---|---|---|
| nothing | `failed`, `exitCode: null`, `NotImplementedError`, `feature` `worker_threads.Worker` | not written |
| `Object.defineProperty(Error, Symbol.hasInstance, { configurable: true, value(error) { return this === Error && Error.isError(error); } });` | the same | written |
| `globalThis.Error = class extends Error {};` | `failed`, `exitCode: null`, `error.name` `Error`, no `feature` | not written |

The second row in the install script of an optional package: `npm-client/optional-script-gap-undoes-install`, case 4.

The rows as a spec (not on `main`): branch of PR #2345, closed, e1e385e020, `tests/no-coi/no-coi-gap-replaced-built-ins.spec.ts`.

The realm the programs share is `distribution/no-coi-node-process-realm`; what rifty's own code reads after a program elsewhere,
`runtime-js/post-guest-paths-use-replaceable-intrinsics` (the drain, `exit` and `fs` paths).
