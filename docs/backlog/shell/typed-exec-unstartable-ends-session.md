---
area: shell
status: draft
title: "A typed `exec` of a file whose interpreter does not start ends the terminal's shell; bash goes on"
created: 2027-01-02
why: "`exec ./tool.py` without python at the terminal drops the cwd, every variable and function and `$?`; interactive bash 5.3.9 stays with `$?` 126"
sources: [docs/public/compat/shell.md, docs/backlog/shell/reference/shell-probe-2027-01-02/repro.md]
code: [packages/shell/src/line-builtins.ts, packages/shell/src/sh-file.ts, packages/shell/src/shell.ts]
---

## Context

Found in the review of #2319 (B39 C3), outside its scope; on main since before it.

An interactive bash does not exit when `exec`'s execve fails (`bad interpreter`, `Is a directory`,
`No such file or directory`, `Permission denied`): it says so, `$?` is 126/127, the session goes on.
Only a program that did start and ended takes the shell with it (`exec ./py` with
`#!/usr/bin/env python3`: env starts, fails, the session ends in both).

rifty's terminal (`Shell.run` with `isTTY` and `terminalInput`, as the terminal passes them) gets a
miss, a missing file and a directory right (`exec nosuch`, `exec ./nofile`, `exec ./d`: the line goes
on, state kept). A file whose `#!` interpreter does not start ends the shell instead: the next line
runs in a fresh one (compat «exec»: «the terminal's tab goes on with a fresh one»).

| Typed, after `V=kept; cd d` | bash 5.3.9 (pty) | rifty main bbd24cd9be |
|---|---|---|
| `exec ../x` (`#!/no/such`) | `bash: /work/d/../x: /no/such: bad interpreter: …`; then `st=126 pwd=/work/d v=kept` | same words (no `bash: `, declared); then `st=0 pwd=/work v=` |
| `exec ../cr` (`#!/bin/bash` + CR) | `bash: /work/d/../cr: /bin/bash^M: bad interpreter: …`; then `st=126 pwd=/work/d v=kept` | same words; then `st=0 pwd=/work v=` |
| `exec ../d; echo same-line $?` | `same-line 126`, state kept | same |
| `exec nosuch`, `exec ..//nofile` | 127, state kept | 127, state kept (words of `..//nofile`: `bash-words-for-unstartable-files`) |

Cause: `exec` in `line-builtins.ts:434` catches an `Exit` a miss raises (`:452` «A typed line goes
on»), but the no-interpreter start in `sh-file.ts:122-143` returns 126 as a status, and `exec` then
throws `new Exit(…, true)` as for a program that ran (`line-builtins.ts:459`); `Shell.run` answers an
ending `Exit` with `this.state = this.start()` (`shell.ts:397`). Repair: the start reports execve's
failure as one (as a miss does), so a typed `exec` returns 126; a non-interactive shell still ends
with it (bash -c: 126). Size by reading: a few lines in `sh-file.ts`/`line-builtins.ts`, plus rows in
`bash-path-interpreter.test.ts` (recorded bash 5.3.9, pty) for the state after.

Reach: an agent or user typing `exec ./script` at the terminal for a script with a python/perl/zsh
`#!`, or a CRLF bash script.

## Reproduce

`reference/shell-probe-2027-01-02/repro.md`: cases `exec …` of `cases.sh` and `cases-tty.json`.

## Challenge

challenge: 2027-01-02 — finding capture; no premise critic (README §Challenge)
