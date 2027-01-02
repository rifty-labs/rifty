---
area: terminal
status: draft
title: "What a background job prints is not shown once the next line is typed on its terminal"
created: 2027-01-02
why: "in bash both streams of the job reach the terminal whenever it prints; in the Workbench terminal what it prints while or after the next line runs is dropped, stdout and stderr, and nothing says so"
user_story: As a developer who starts a program with `&` and goes on typing, I want to see what it prints, but today its output stops at my next line.
sources: [docs/backlog/terminal/reference/background-output-after-next-line/probe.spec.ts, docs/backlog/terminal/reference/background-output-after-next-line/bash-pty.py, docs/backlog/terminal/reference/background-output-after-next-line/main.txt, docs/backlog/terminal/reference/background-output-kept/order.spec.ts, docs/backlog/terminal/reference/background-output-kept/table.txt, docs/backlog/terminal/reference/background-output-kept/prices.txt, docs/backlog/terminal/reference/background-output-kept/prototype.patch, docs/adr/shell/0121-background-jobs.md, docs/public/compat/shell.md, PR #153]
code: [packages/workbench/src/glue/pty-client.ts]
---

## Context

S2 (the coordinator's word, 2027-01-02, H93); not being fixed until the question below is answered.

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

### A prototype, not in the product

`<kept>` = `docs/backlog/terminal/reference/background-output-kept`. The owner sends each chunk of a job with the `rid` of
the line that started it (`pty-server.ts`, `#emitChunk`), so the page need not guess whose it is. `<kept>/prototype.patch`, also
the branch `t3/h93-background-output-kept-aside` (`aedd20eb18`, no PR): `pty-client.ts` keeps the sink of every admitted run until
the terminal closes, not the last one's alone.

`<kept>/order.spec.ts`, main 9b2261f8c5 and the same with the patch, 2027-01-02, Chromium, COI. Path: the Playground's
terminal widget over `createPlaygroundTerminalUi` over a Workbench terminal, keys typed at the widget; the Playground itself was
not opened. rifty 3 rounds a cell, bash 5.3.9 on a pty 5. {one job, one that goes on after it printed, 200
lines, two jobs} × {prints before, during, after the next line} × {`echo`, a long line, `wait`, `wait %1`, Enter, `fg`,
`jobs`, Ctrl+C of `sleep 30`}, those that can meet. `table.py` prints every order seen (`table.txt`); the 57 cells bash has too:

| main → prototype | cells |
|---|---|
| `as bash` → `as bash` | 13 |
| `not all shown` → `as bash` | 29 |
| `not all shown` → `all shown, other order` | 11 |
| `all shown, other order` → `all shown, other order` | 4 |

`output of another cell's job, or on the second tab: 0; worse on the prototype than on main: 0`. What is other in the 15:
bash prints `Done` before the `slept` of `sleep 4; echo slept`, rifty after it; `^C[1]+  Done` on one row; `fg` is not
implemented. All three are on main too. Bare prompts
are left out: bash prints on the prompt's row, rifty draws the prompt again under the output, on main too.

Not mended by it, main and prototype alike `shown 0 of 1`, bash shows it: what a detached child of `node` (`stdio: 'inherit'`)
prints after its parent ended, by itself or by Ctrl+C, and what a job of an `sh -c` line prints after Ctrl+C of that line
(compat `shell.md`: such a job ends with the line). Where the child's output is lost: not traced.

### What it costs (`<kept>/prices.txt`)

1. A unit row holds today's rule: `pty-client.test.ts` "retires stale output authority when a newer run is admitted",
   with the patch `expected [ 'stale' ] to deeply equal []`. The rule came with `d7c80b8136` (2026-07-18, "fix(playground):
   close workbench contract blockers"); before it a late chunk went to the sink of the session's latest run. Its reason was not
   found: the commit has no body; `apps/playground/CHANGELOG.md` states the rule ("late output remains scoped to its admitted run
   and is retired on replacement, close, fence, or owner disconnect") without one; nor is one in the text and comments of
   PR #153, in `docs/adr/` or in `docs/backlog/` (searched: late output, stale output, trailing, sink).
2. A reader that `attach`es for the time of one line gets the job's output too. `execLine('sleep 2; echo own')` beside a live
   job: main `"own\n"`, prototype `"LATE\nown\n"`; `$(…)` and `> file` stay clean. So read `execLine` / `lines()` of
   `tests/browser-unit`, and the shell tool of the Playground's agent (`playground-agent-host.ts`: by the code, not by a run).
   `npm-registry-settings.spec.ts:110` (`pgrep` beside two `npm view … &`): main `20 passed`, prototype `17 passed`, `3 failed`,
   a frame of npm's spinner before the answer.

## Question

What does a reader attached for one line see: (a) the terminal's whole screen, a job's output included, or (b) its own
line's output only, for which the listener has to know whose line a chunk is, a change of the public `attach`?

## Next

Owner terminal (the page's end of the pty). The question is the user's. Trigger: its answer.
