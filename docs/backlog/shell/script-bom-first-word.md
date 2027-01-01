---
area: shell
status: draft
title: "A sh file whose first line starts with a BOM runs that line as nothing, where dash runs it as a command"
created: 2027-01-01
why: dash reports `1: \uFEFF#!…: not found` for the line; rifty's sh skips it silently
sources: [PR-2276]
code: [packages/shell/src/sh-open.ts]
---

## Context

Found by B09 (2027-01-01): `execFile('./f')` of an executable `f` = `\uFEFF#!/usr/bin/env node\n` + a JS line.
The kernel sees no `#!` (the BOM comes first), so the file is a sh script. dash 0.5.12-12ubuntu3 (`/bin/sh`,
beside Node 24.16.0) vs rifty's sh in the in-process parity runner:

| | stderr | exit |
|---|---|---|
| dash | `./f: 1: \uFEFF#!/usr/bin/env: not found`, `./f: 2: Syntax error: word unexpected (expecting ")")` | 2 |
| rifty | `./f: 2: Syntax error: word unexpected (expecting ")")` | 2 |

In sh, `#` starts a comment only at the start of a word; `\uFEFF#!/usr/bin/env` is a word. Not measured: a file
whose later lines run (`$?` after line 1, an `&&` on it). Cause not read: the shell decodes with `ignoreBOM: true` (`sh-open.ts`),
so the BOM reaches the lexer; whether it reads U+FEFF as a blank is a hypothesis. Probe: a
parity case of PR 2276's work, not kept in the repo: that file written by the case, `execFile('./sb-bom.js', cb)`.
