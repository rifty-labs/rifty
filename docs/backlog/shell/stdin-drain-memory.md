---
area: shell
status: draft
title: "`tail`, `wc`, `grep` and `cat -n` hold stdin that comes in one read twice in memory"
created: 2027-01-01
why: since B42 a `< f` or a pipe of some hundred MiB ends these commands at a smaller input than before
code: [packages/shell/src/commands/_shared.ts]
---

## Context

`readAllStdin` holds the whole input for `wc`, `head`, `tail`, `grep`, `cat` with options, `git commit -F -`
and `git apply`. Since B42 (PR #2261) it copies each read: a source may fill its buffer again
(`StdinReader.read`). rifty's own pipe and `< f` hand the input over in one read, which was kept as it
was and is now held twice; their bytes are not refilled.

Measured 2027-01-01, Node 24.16, `Shell` over `MemoryFsSync`, main 30df356868 → PR #2261, largest input
that was answered under `systemd-run --scope -p MemoryMax=1G -p MemorySwapMax=0`, MiB, one bisection to 16:

| input | `tail -n 1` | `wc -l` |
|---|---|---|
| `< f` | 652 → 404 | 466 → 311 |
| `cat f \|` | 388 → 264 | 311 → 233 |
| a host's reader, 64 KiB a read | 388 → 373 | 311 → 295 |

Peak RSS at 100 MiB of `< f`, MiB, median of 3: `tail -n 1` 262 → 362, `wc -l` 369 → 468, `grep -c x`
501 → 631, `cat -n` 1516 → 1613. `head` and the two `git` readers: not measured.

Past the limit, the same on both trees, 250 to 700 MiB: the process is killed by the cgroup; under
`prlimit --data=1.5G` the command is 1 with `tail: Array buffer allocation failed` or `wc: Failed to
allocate memory` and the shell runs the next one, or V8 aborts the process. No short output with 0 from
`tail` or `wc < f`; where `cat f` is what fails, the pipe's status is its last command's, 0, as on main.

Chromium 148, no limit set (a machine of 59 GiB): `tail -n 1 < f` and `wc -l < f` of 2040 MiB answer on both
trees; a file of 3072 MiB cannot be made on either (`Array buffer allocation failed`).

Dedup: `filters-answer-at-stdin-end` is when these commands answer, not what they hold.

## Next

Owner shell, with the PR that moves the copies of the commands into the stdin wrapper (planned after #2261).
