---
area: distribution
status: draft
title: Ephemeral restart loses files written by a retained bin
created: 2026-12-17
why: A successful runBin can leave readable output that disappears on same-page restart.
sources: [ADR-0377, ADR-0601]
code: [packages/workbench/src/workers/no-coi-owner-core.ts, packages/runtime-js/src/host.ts, packages/rifty/src/sandbox.ts, packages/rifty/src/sandbox-restart.ts, packages/workbench/src/workers/no-coi-project-fs.ts, packages/workbench/src/workers/no-coi-owner-stop.ts]
---

## Context

Chromium, no-COI toolchain SDK, ephemeral storage, d0a8aa26e. No registry
or twins. Write these two files through sandbox.fs, then open /app.

- /app/node_modules/.bin/write contains `#!/usr/bin/env node` then `import('../write/main.cjs');`
- /app/node_modules/write/main.cjs contains `require('fs').writeFileSync('/app/out','written')`

`await sandbox.toolchain.runBin({cwd:'/app',binPath:'/app/node_modules/.bin/write',args:[]})`
exited 0. Reading /app/out returned `written`. After
`await sandbox.restart({preview:{src:''}})`, the read failed with ENOENT.
The report had `unflushedWrites: false`. That marker tracks public writes.

ADR-0377 covers activation and acknowledged public writes. A retained
runBin returns only exitCode, startBin only port. Neither refreshes the
host image. A retiring runBin carries a snapshot (ADR-0601), and so does the
end of a startBin server that ended by itself (B16,
`tests/no-coi/no-coi-resident-exit-files.spec.ts`).

Same loss for a server still running: Chromium, ephemeral, 9240e6397c,
5/5 runs. startBin, the server writes `/app/prog-start.txt` and, on a
request, `/app/prog-late.txt`; `await sandbox.stopResident()` returns
`{unflushedWrites: false, resident: null}`, and both reads fail with ENOENT
(`VfsError`), as for the retained runBin above after `restart()`. Files the
host wrote before and during the run stay. Since B16 that `stopResident()`,
and `restart()` or `dispose()`, report `unflushedWrites: true` unless the
page took the server's files as it ended (`host.ts` `residentUnvouched`;
the rule: ADR-0377 2027-01-01; its cells: `sandbox-restart.fault.test.ts`
"the report after a resident"). The weak spot: it is `true` also for a
server that wrote nothing, because the page cannot tell whether it wrote.
The files are still lost.

Why: memory `flushBeforeRestart` answers `true` without asking the Worker
(no stop is sent), and the Worker is then terminated with no frame. The
resident's writes are not counted (`no-coi-project-fs.ts` `effects()` counts
only commands).

Routes seen, undecided:

| Route | Writes kept | Report, server wrote / wrote nothing | Cost |
|---|---|---|---|
| B16 | no | `true` / `true` | the `residentUnvouched()` check in `replaceWorker` and `disposeSandbox` |
| C: the Worker tells the page once that its resident wrote | no | `true` / `false` | a new Worker→page message, plus a hook on the program's writes kept apart from the host's |
| A: Stop in memory takes the recovery image before terminate | yes | `false` / `false` | a new page→Worker request, a 1 s liveness bound as on OPFS, and a way past the owner's `fs-result`-only filter after a stop (`no-coi-owner-stop.ts`). Image cost as in `no-coi-command-snapshot-transfer` |

Also a limit of this recovery: a restart from memory to disk after a `project.run` may give a file saved at `/workspace` or `/tmp` the time of the image's directory; its bytes stay (#1738).

And another, where storage turns from memory to OPFS within a session: the image is written over what OPFS
holds, never in its place. Chromium, 2227e85790 (main), OPFS with `/app/gone.txt` and `/app/out/old.txt`, then a
memory Worker, then OPFS again, 1 run each. A project command that removes `gone.txt`: the file is back. One that
replaces the directory `out` with a file: `stopResident()` rejects with `ENOTEMPTY`, the next one too. Since B16
the same two outcomes follow a startBin server that ended by itself (before: its files were lost and
`stopResident()` passed).

And where the program replaced a builtin the image is collected with. Chromium, ephemeral, 1 run each: a program
that sets `Array.prototype.sort = () => []` leaves an image with times and no files. The page's check takes it, and
`stopResident()` rejects with `ENOENT: /app`, the next one too; the host's `/app/host.txt` reads `ENOENT`. So after a
project command on main (6547174043) and since B16, and since B16 after a startBin server that ended by itself
(before: `stopResident()` passed, the host's file was there). One place for both: `validateActivationState` takes a
time or a mode of a path the image does not hold.

A `sort` that never returns (`Array.prototype.sort = () => { for (;;); }`): the end of a startBin server that exits by itself is
never told, no `exit` in 15 s; `stopResident()` works, `unflushedWrites: true`, the host's file stays (Chromium, memory, 81b220013e,
1 run; before B16, 24ad7aee0f: `exit`, code 3). A project command that does so never completes, on both. A `sort` that works
changes nothing: core-js 3.52.0 with `sort` forced, alone or with 11 more methods, or a hand-written merge sort; server and project
command, 36 of 36 runs (81b220013e).

## Question

Which bin effects should survive memory restart, including files created
before a resident starts listening? Revisit when defining SDK bin recovery.
For a running server's Stop: C (exact report) or A (writes kept)?
