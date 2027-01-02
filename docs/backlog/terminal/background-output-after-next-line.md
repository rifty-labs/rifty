---
area: terminal
status: draft
title: "What a background job prints is not shown once the next line is typed on its terminal"
created: 2027-01-02
why: "in bash both streams of the job reach the terminal whenever it prints; in the Workbench terminal what it prints while or after the next line runs is dropped, stdout and stderr, and nothing says so"
user_story: As a developer who starts a program with `&` and goes on typing, I want to see what it prints, but today its output stops at my next line.
sources: [docs/backlog/terminal/reference/background-output-after-next-line/probe.spec.ts, docs/backlog/terminal/reference/background-output-after-next-line/bash-pty.py, docs/backlog/terminal/reference/background-output-after-next-line/main.txt, docs/adr/shell/0121-background-jobs.md, docs/public/compat/shell.md]
code: [packages/workbench/src/glue/pty-client.ts]
---

## Context

Found by a neighbouring thread of the manager of fixes 4. `<ref>` = `docs/backlog/terminal/reference/background-output-after-next-line`.

`probe.spec.ts` (how to run it is in `playwright.config.ts` beside it), `main` 9b2261f8c5, 2027-01-02, Chromium, COI. Path:
the Workbench terminal, each line `run(line, { stdinIsTTY: true })`, as the Playground's tab runs a typed one. Two jobs,
`( sleep …; printf …; printf … >&2; echo x > <file> ) &` and the same by `node -e "setTimeout(…)" &`; 3 rounds a cell. The same
lines in GNU bash 5.3.9, interactive on a pty. `main.txt`, alike for both jobs and for stdout and stderr:

| The job prints | rifty | bash |
|---|---|---|
| no next line | `3 of 3 (after)` | `3 of 3 (after)` |
| before `echo next`, Enter or `sleep 4` | `3 of 3 (before)` | `3 of 3 (before)` |
| while `sleep 4` or `wait` runs | `0 of 3` | `3 of 3 (while)` |
| after `echo next` or Enter | `0 of 3` | `3 of 3 (after)` |
| after `echo next` typed on a second terminal | `3 of 3 (after)` | not run |

In every cell `the job ran to its end 3 of 3` (its file is there); round 1, printed whole, has the `Done` line in every cell. What was not shown did not
come later either: each cell watches on after the next line, then types Enter.

By the code: `pty-client.ts` keeps one `trailing` sink a session, that of the last admitted run (`pty:run-ready`), and a
`pty:chunk` of a run that is neither running nor that one has no sink.

no-COI, the SDK's `project().run`: the job is refused, `shell.background` (`main.txt`), as compat `shell.md` says.

Dedup: `shell/background-job-model.md` (`fg`, `bg`, a job's lifetime) and `shell/background-job-stdin.md` (its stdin) do
not have it; ADR-0121 decides that jobs "stream output asynchronously"; compat `shell.md` row "`cmd &`, `$!`, `jobs`" did
not name it, it does now. Nothing in `docs/process/traps.md` or `docs/adr/README.md` §Declined concepts (searched:
background, trailing, `&`).

## Next

Owner terminal (the page's end of the pty). Trigger: a program left running with `&` whose output is read.
