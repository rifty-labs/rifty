# bash-hook-rows-for-A33.patch

Rows for a defect of `main`, taken out of PR #2299. SIGINT to the group of `sh -c "trap 'echo trapped' INT; git …; echo on"`
while a `#!/bin/bash` or `#!/usr/bin/env bash` hook runs a program that catches it and ends with 0. In-process host.

Apply, on #2299's a1d8a2657d8e2c10f400910238ead6efd57c6fce or a main that has it: `git apply bash-hook-rows-for-A33.patch`.
Run: `npx vitest run --project integration tests/integration/exec-in-git-hook.parity.test.ts`.

Adds 12 rows «declared, a defect (red = fixed, make it parity)»: 3 hooks × 2 shebangs × `exec node h.cjs` and `node h.cjs`, and a
field `trapped` to all rows. The real git is read live.

| | real git 2.43.0 | rifty |
|---|---|---|
| `pre-commit`, `commit-msg` | no commit | the commit is made |
| `pre-push` | nothing pushed | `refs/heads/main` pushed |
| the trap of the outer `sh` | runs | runs with `node h.cjs`, does not with `exec node h.cjs` |

With `#!/bin/sh` hooks rifty answers as git.

Run on a1d8a2657d8e2c10f400910238ead6efd57c6fce, Node 24.16.0, WSL: 28 of 28 (12 parity rows, 4 on the configuration git reads, these 12), `bash-hook-rows-for-A33.run.txt`.
Before the cut, on 569c1675d8 with the same 12 rows: 24 of 24.
To use it as a red test: in the 12 rows expect `real` of rifty. The `src` of #2304 as of 2027-01-01 15:29 CET left the six `exec` rows as
they were; the six without `exec` were not run with it.
When fixed: make the rows parity, drop the sentence on bash hooks in `docs/backlog/kernel/exec-status-under-group-signal.md`; `git.md`
(row «A killed git», source `tools/compat-matrix-generator/cli.js`) says «Ctrl-C during `pre-push` stops the send», which these rows contradict.
