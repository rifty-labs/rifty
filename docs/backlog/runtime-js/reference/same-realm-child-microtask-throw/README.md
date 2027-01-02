# A same-realm child's microtask throw (2027-01-01)

`eval-parent.case.mts`: a `node-cli-eval` case (one JSON line); run it as the parity runner runs a case from
`tools/node-parity-runner/cases/` (`runCase`). Node v24.16.0, linux-x64; rifty main `45f45b5e25` (in-process
parity runner: no Worker route, so `node <file>` is a same-realm child). The parent `-e` spawns the child with
piped stdio and prints `{code, o: child stdout, report: /Error: boom/ in child stderr}`.

| child | Node: parent / child | rifty |
|---|---|---|
| `throw new Error("boom")` | 0 / 1, report | as Node |
| the throw in `setTimeout` | 0 / 1, report | as Node |
| the throw in `queueMicrotask` | 0 / 1, report | parent 1, the report on the parent's stderr, no line printed |
| its own `uncaughtException` listener + the microtask throw | 0 / 0, `child heard boom` | parent 1, the child's listener not called |

Kernel-Worker children (`child-worker` kind, a parent file spawning the same three throws): child 1 with the report,
the parent lives, as Node.
