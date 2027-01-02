---
area: shell
status: draft
title: Which GNU coreutils/grep/findutils versions the shell answers as — 16 rows differ between CI's 9.4 and 9.7
created: 2027-01-01
why: "rifty's cp/mv rows answer as coreutils 9.4 (CI's, ubuntu-24.04), while compat and other fixtures name coreutils 9.7; on a current distro 16 of them answer otherwise"
sources: [docs/backlog/shell/reference/oracle-version-drift/three-columns.json, packages/shell/fixtures/empty-operand/linux.json, packages/shell/fixtures/cp-mv-same-entry/linux.json, docs/public/compat/shell.md]
code: [packages/shell/src/commands/mv.ts, packages/shell/src/commands/cp.ts, packages/shell/tests/_gnu-recorded.ts]
---

## Context

Found by PR t3/shell-declared-tests-recorded-gnu: `empty-operand-declared` / `cp-mv-same-entry-declared`
now run on a recording (bash 5.3.9, the named target; coreutils 9.4, grep 3.11, findutils 4.9.0:
CI's, runner image ubuntu24/20261129.29 lists coreutils 9.4-3ubuntu6.3, findutils 4.9.0-5build1).
Dedup: no item or trap names the coreutils target (`docs/backlog/shell/*`, `traps.md`,
`adr/README.md` §Declined concepts). `cd ""` (bash 5.3 refuses, rifty did not) was a rifty defect
against the named bash, not drift: audit B46, fixed by PR t3/fix-b46-cd-empty-operand.

Of the 21 rows red on Ubuntu 26.04 before the recording, 3 differ only by uutils (`env ""`,
`realpath ""`, `realpath f ""`: GNU 9.7 = 9.4 = rifty), 2 are `cd ""`; rifty answers the other 16
as coreutils 9.4 and GNU coreutils 9.7 (`gnu*` on Ubuntu 26.04) otherwise (`LC_ALL=C`; trees as in
those tests):

| rows | 9.4 = rifty | 9.7 |
|---|---|---|
| `mv -n` onto an existing name (12): `mv -n {f,d,l} ""`, `mv -n l l2`, `mv -n dangling dangling`, `mv -n f dangling`, `mv -n f f`, `mv -n l l`, `mv -n f l`, `mv -n l f`, `mv -n d/a f d/`, `cd p && mv -n . ../e` | `mv: not replacing 'X'`, 1 | silent, 0 |
| dir in the way (4): `cp -r l ""`, `mv f ""`, `mv l ""`, `cp -r d e` (child `e/d/a` a dir) | `… cannot overwrite directory 'T' with non-directory`, 1 | `… with non-directory 'SRC'`, 1 |

Not measured on 9.7: the other frozen 9.4 fixtures (`glob-pathname/linux.json`,
`links-trailing-slash/linux.json`, `stdin-readers/linux.json`, `bash/conditionals/linux.json`); the
declared rows of the two tests (a reviewer's sample of 36 matched 9.4 on 9.7).

Reproduce: 9.4 — `docker run ubuntu:24.04` (24.04.5), the recording command in
`packages/shell/tests/_gnu-recorded.ts`; 9.7 — Ubuntu 26.04 host, `gnu*` first on `PATH`. Probe and
its output (host, 9.7 + bash 5.3.9, the recording, per row, with trees):
`reference/oracle-version-drift/` (`node three-columns.mjs <worktree> <tmpdir>`).

Documents and fixtures name different versions:

- coreutils 9.4: compat rows for same-entry `cp`/`mv`, the empty operand, `name/` operands and
  globs; `cp-mv-diagnostics-name-operand.md` ("coreutils 9.4 wording"); the `stdin-readers`
  recording (B42: `cat`, `wc`, `head`, `tail`, `sort`, `uniq`, `timeout`; with sed 4.9 and bash
  5.2.21, not the named 5.3.9) and the `bash/conditionals` recording; CI.
- coreutils 9.7: compat rows for `chmod`, `sort`/`uniq`, `head`/`tail`, `timeout`; `ls` fixtures.
- grep / findutils: 3.11 / 4.9.0 in the empty-operand, cp-mv, links-trailing-slash,
  stdin-readers (`xargs`) and bash/conditionals recordings;
  3.12 / 4.10.0 in `fixtures/grep`, `fixtures/find`, `fixtures/xargs`.

## Question

Which coreutils, grep and findutils versions does the shell answer as, one for all commands? Moving
these rows to 9.7 changes rifty (`mv -n`, the cp/mv message) and their recordings (re-recorded with
9.7), and may move the other 9.4 fixtures; staying on 9.4 moves the 9.7 rows of compat and their
fixtures.
