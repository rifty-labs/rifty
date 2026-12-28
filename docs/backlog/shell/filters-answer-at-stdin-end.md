---
area: shell
status: draft
title: "`grep`, `head` and `cat -n` answer before their stdin ends"
created: 2026-12-23
why: a program that writes to `spawn('head', ['-n', '1'])` and waits for the line before it ends stdin waits forever
sources: [docs/public/compat/process.md]
code: [packages/shell/src/commands/_shared.ts, packages/shell/src/commands/grep.ts, packages/shell/src/commands/_file-parts.ts]
---

## Context

Two more limits of the same commands, PR #1714 review; `sort` and `uniq` have neither (`_records.ts`).
A `stdin.read()` that fills one buffer again (`FileHandle.read` into a `Buffer.alloc(2)`) garbles
`cat -n`, `grep`, `head`, `tail`, `sed`: `readAllStdin` keeps the chunks without a copy. And a file is
worked through in one turn: `timeout 0.001 grep -v z big` is 0 with the whole output (GNU: 124), Ctrl+C
waits for the end; `cat -n`, `sed`, `wc` too.

Found in the PR #1210 review. They read stdin with `readAllStdin`, so `head -n 1` and
`grep --line-buffered` print nothing while stdin is open; GNU's print each line as it comes, and `head`
exits after its last one. `cat` without options does it since #1210. `tail` and `wc` answer at the end
in GNU too: only `head`, `grep` and `cat` with options differ.

Same readers, PR #1709 review: `{ head -n 1; cat; } < f` and `{ grep -m 1 x; cat; } < f` print nothing
after the first command, GNU's leave the file where they stopped. `sed`'s `q` does it with
`LineReader.giveBack`, but not in a sh file of Workbench (`sh s.sh < f`, `./s.sh < f`): its stdin comes over
the worker's channel, which takes nothing back.
