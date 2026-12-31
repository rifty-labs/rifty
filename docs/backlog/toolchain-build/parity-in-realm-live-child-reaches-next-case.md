---
area: toolchain-build
status: draft
title: A parity case of the shared realm that ends with a live same-realm Node child can change the output of the next case
created: 2027-01-01
why: two direct `runInRifty` calls in one process; the first reds at the drain cap with its child alive, the second returns early with the first one's output, a second red that names the wrong case
sources: [reference/parity-in-realm-live-child/a-slow-child.case.ts, reference/parity-in-realm-live-child/b-next.case.ts, reference/parity-in-realm-live-child/probe.mts]
code: [tools/node-parity-runner/src/case-bounds.ts, tools/node-parity-runner/src/run-in-rifty.ts, tools/node-parity-runner/src/types.ts]
---

## Context

Audit G15, 2026-12-29, S4. Runs below: `main` 92dbdeac68, 2027-01-01, Node v24.16.0, Linux,
`tsx reference/parity-in-realm-live-child/probe.mts <shared|worker>`. Each first case reds with `keepalive drain cap
(1000ms)`; alone, the next one prints `"next fully ran\n"`.

| First case leaves | next case, `shared` | next case, `worker` |
|---|---|---|
| `spawn`, the child ends in the next case (the audit's) | `"from old child\nfrom old exit 0 null\n"` | right |
| `fork`, killed by the case 1 ms before the cap | `""` | right |
| `fork`, a silent child | right | right |
| `spawn`, a silent child with 200,000 unread stdin bytes | right | right |

`worker` = the first case carries `patchesSharedRealm`: it runs in a disposable Worker. That is the contract already:
"Includes same-realm Node children" (`tools/node-parity-runner/src/types.ts:38`).

Through the CLI (`pnpm test:parity '' <the reference folder>`) the next case does not run: `a-slow-child.case.ts leaked
a shared intrinsic. Check patchesSharedRealm`, `run cut short: 0 of 2 case(s)`, exit 1.

## Who has this shape today

No case and no vitest wrapper ends with a live same-realm child, by run with a spy on the process table:

- `*.case.ts`: 707 of 1219 run in the shared realm. One starts a Node child without the flag,
  `cases/child_process/parent-disconnect-close.case.ts:8` (`fork`): it has ended by the case's end. One starts `bash`
  children, `cases/child_process/bash-inherited-options.case.ts`: ended too.
- `*.test.ts` of the runner, `case-bounds.test.ts` included: none starts a child in the shared realm.
  `cases/http/client-teardown-matrix.test.ts` did not finish under the spy in 230 s; by reading, it starts none.

## Tried

Kept on the branch `t3/g15-kept-aside` (057f891df8), not merged.

- SIGKILL, as the case ends, of the processes it left alive (`probe.mts kill`): the child with unread stdin gives the
  runner an uncaught `write EPIPE`, and the `spawn` cases after it print `""`, 3 of 3; on `main` they are right.
- The same run: a child's end reaches the parent by more than one way. The `spawn` child's `'exit'` listener prints to
  the host's console between the cases; the silent `fork`'s end turns the next case into `""`.
- The handles' listeners dropped before the SIGKILL (057f891df8): the silent `fork` leaves the next case right, the
  `EPIPE` and its 3 of 3 stay.

Dedup: no item, trap or declined concept names a live child at a case's end (grep over `docs/backlog`, `traps.md`,
`docs/adr/README.md`); trap `parity-shared-realm-async-patch` is the patched `Promise.prototype.then`,
`parity-verdict-shares-case-process` the runner's verdict and exit.

## Next

Owner toolchain-build (parity runner). Trigger: a case or wrapper of the shared realm that leaves such a child alive.
