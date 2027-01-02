---
area: terminal
status: draft
title: "Around a background job the terminal's screen differs from bash's: the `Done` line's place, and a detached child of `node`"
created: 2027-01-02
why: "bash prints a job's `Done` before the output of the line it ended during, and on a row of its own after `^C`; it shows what a detached child of `node` prints after its parent ended. The Workbench terminal prints `Done` after that output, on the `^C` row, and shows nothing of the child"
user_story: As a developer who starts a program with `&` and goes on typing, I want the screen to read as bash's, but today a job's `Done` comes after my next line's output and a detached child's output is not shown.
sources: [docs/backlog/terminal/reference/background-output-kept/order.spec.ts, docs/backlog/terminal/reference/background-output-kept/quick-fix.spec.ts, docs/backlog/terminal/reference/background-output-kept/bash.py, docs/backlog/terminal/reference/background-output-kept/table.py, docs/backlog/terminal/reference/background-output-kept/table.txt, docs/public/compat/shell.md]
---

## Context

What a job prints reaches its terminal whenever it prints (H93, 2027-01-02: browser `terminal-background-output.spec.ts`,
bash 5.3.9 recorded). Left, by `<kept>/table.txt` (`<kept>` = `docs/backlog/terminal/reference/background-output-kept`;
`order.spec.ts` on main 3bf532dad0 and with the H93 fix, Chromium, COI; the Playground's terminal widget, keys typed
at it; bash 5.3.9 on a pty; `table.py`): of 60 cells bash has too, 42 as bash, 15 all shown in another order, 3 not
shown; none worse than main, no output of another cell or on a second tab. What is other in the 15:

- bash prints `[1] Done` before the `slept` of `sleep 4; echo slept` that ran while the job ended; rifty after it.
- after Ctrl+C of `sleep 30`, bash ends the `^C` row and prints `[1] Done` under it; rifty prints it on the `^C` row.
- `fg` is not implemented (compat `shell.md`; `shell/background-job-model`).

Not shown, bash shows it (`shown 0 of 1`, main alike): what a detached child of `node` (`stdio: 'inherit'`) prints
after its parent ended, by itself or by Ctrl+C. Where its output is lost: not traced. The job of a `sh -c` line ended
by Ctrl+C ends with the line: `shell/background-job-model`.

The Playground's "Stop and rerun" button (`TerminalPanel.tsx` `inspectQuickFix`) lays what comes on stderr to the line typed
last, and a listener is not told whose a chunk is. `<kept>/quick-fix.spec.ts`, Chromium, 2027-01-02, a job's `EADDRINUSE` while
`sleep 15; echo ENDED` runs: with the fix ``Stop and rerun sleep 15; echo ENDED``, on main `no button`. A press ends nothing
today: `ENDED shown 1`. The button is dead on main too, with no job: `Attempting to access a stale value from <Show>`, the
line is not run again. Once it is mended, this offer would end the wrong command.

Bare prompts are left out of the table: bash prints on the prompt's row, rifty draws the prompt again under the output.

## Next

Owner terminal. Trace the detached child's output first (`child_process` stdio after the parent's end, or the
terminal's sink); the `Done` place is the shell's notice timing (`packages/shell/src/jobs.ts`); the button's offer needs the
chunk's line told to the panel, a change of the public `attach`.
