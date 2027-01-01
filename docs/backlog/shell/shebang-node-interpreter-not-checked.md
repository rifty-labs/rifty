---
area: shell
status: draft
title: "A `#!` naming any absolute `…/node` runs with node, though no such file exists, where Linux answers ENOENT"
created: 2027-01-01
why: a file run by its path whose interpreter is absent runs and exits 0 in rifty; Node's spawn reports ENOENT (execve)
sources: [tools/node-parity-runner/cases/child_process/shebang-absent-node-interpreter.case.ts, tools/node-parity-runner/cases/child_process/same-realm-shebang.case.ts, docs/public/compat/shell.md, PR-2276]
code: [packages/vfs/src/interpreter-line.ts, packages/shell/src/executable-file.ts]
---

## Context

`isNodeInterpreter` (`interpreter-line.ts`) is `interpreter.startsWith('/') && interpreter.endsWith('/node')`; the
file it names is not looked up. Declared: compat shell.md «Running a file» («any `…/node` run it with node»),
`executable-file.ts` header («any absolute `…/node`; declared»).

Measured 2027-01-01, Node 24.16.0 vs the parity runner, executable `sb-missing` = `#!/no/such/dir/node` + a line
printing its arguments, `execFile('./sb-missing', ['a'], cb)`:

| route | Node | rifty |
|---|---|---|
| a child on a Worker (`kind: 'child-worker'`; on main too) | `e.code` `ENOENT`, stdout `""` | 0, `ran a` |
| a same-realm child (PR 2276; on main B09's `SyntaxError`) | `ENOENT`, `""` | 0, `ran function sb-missing a` |

Both rows are `nodeDeclared` in the cases above (red when rifty answers ENOENT). Reach: a bin or script whose `#!`
names a node at a path this machine lacks (`#!/opt/node/bin/node`); rifty's own node stands at any such path.

## Question

Repair route named by the B09 coordinator, undecided: ENOENT when the VFS has no file at the interpreter's path,
as execve. It changes what runs today wherever a project's `#!` names a host path (`/usr/local/bin/node`); which
paths the machine provides as its node is the open fork (compat `process.md` «Commands other than `node`» lists
`/bin/…`, `/usr/bin/…` for `node` by name).
