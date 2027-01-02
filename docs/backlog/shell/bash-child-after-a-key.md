---
area: shell
status: draft
title: "A bash under a line goes on after Ctrl-C as bash does: past a program that caught it, and through its EXIT trap"
created: 2027-01-01
why: "a bash script or hook that removes its lock in `trap … EXIT` leaves it after Ctrl-C"
user_story: "As a user with a bash hook that runs `trap 'rm -f .lock' EXIT`, I want Ctrl-C to remove the lock, but today it stays."
sources: [docs/backlog/shell/reference/a33-signal-readings.md, docs/public/compat/shell.md, docs/backlog/shell/missing-posix-builtins.md]
code: [packages/shell/src/foreground-sh.ts, packages/shell/src/traps.ts]
---

## Context

Ctrl-C while a `bash` without an INT trap waits for a program: as `bash ./x` on a typed line or as a git hook
(readings: the reference file, "A bash under a line", main 77e867be0e; bash 5.3.9).

| the bash file | bash 5.3.9 | rifty |
|---|---|---|
| `trap 'rm -f lk' EXIT; touch lk; node h.cjs` | the trap runs, `lk` is gone, whatever `h` makes of the key | no trap, `lk` stays |
| `node h.cjs; echo rest`, `h` catches the key and exits 0 | goes on: `rest`, its own status | ends with 130 |

dash does neither, and rifty reads as dash. One cause by the code, not traced in a run: `runForegroundSh` marks the
`sh` dead at the key (`died`) whichever shell it is; bash decides by how the program ended.
It holds up another gap. Under `trap '' INT` git 2.53 gives INT back to a commit's hook (not to a push's) and npx to
its program: `#!/bin/bash`, `trap 'echo caught; exit 1' INT; node h.cjs` runs the trap there, so `sh -c "trap '' INT; git
commit …"` makes no commit; rifty's bash stays deaf and the commit is made. Letting it hear (tried in PR #2304) put the
two rows above in place of today's right ones: a hook `node h.cjs; git status` was cut, its commit lost.
The same order for xargs: GNU's inherits an ignored INT (`trap '' INT` over `printf next | xargs git commit -m`: git 2.53
commits, here xargs dies of the key, no commit). Letting it (tried in PR #2304) made the commit of `sh -c "trap '' INT; git
commit …"` over a hook `git diff --cached --name-only | xargs node h.cjs`, `h` exits 0 of the key: live makes none.
It holds up `npx-after-a-key` too.
Related: `missing-posix-builtins` (a script line of the built-in npm, a stopped no-COI command).
