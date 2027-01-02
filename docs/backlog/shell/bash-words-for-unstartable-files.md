---
area: shell
status: draft
title: "bash's words for a file that does not start: a directory, `exec` of a missing name, a CR on a `#!/bin/bash` line with a word"
created: 2027-01-02
why: "same statuses, other text: `./d` says `is a directory` (bash 5.3: `Is a directory`), `exec .//nofile` names `/work/nofile`, `#!/bin/bash -e` + CRLF throws NotImplementedError where bash says `-\\r: invalid option`"
sources: [docs/public/compat/shell.md, docs/backlog/shell/reference/shell-probe-2027-01-02/repro.md, docs/backlog/shell/reference/command-resolver-discovery-bash-3.2.57.md]
code: [packages/shell/src/command-miss.ts, packages/shell/src/bash-program.ts, packages/shell/tests/command-resolver-discovery.test.ts]
---

## Context

Found in the review of #2319 (B39 C3), outside its scope; on main before it. Status is bash's in
every row; only the words differ. GNU bash 5.3.9 in the pinned `ubuntu:24.04` (dash 0.5.12-6ubuntu5),
`/work` the cwd; rifty main bbd24cd9be, `bash -c` in a bare `Shell` (the terminal the same without
`bash: line 1: `, declared).

| Line | bash 5.3.9 | rifty |
|---|---|---|
| `bash -c ./d`, `d/`, `./d/../d` (a directory) | `bash: line 1: ./d: Is a directory`, 126 | `… ./d: is a directory`, 126 |
| `bash -c 'exec .//nofile'`, `exec d//nofile`, `exec /work//nofile` | `/work//nofile`, `/work/d//nofile`, `/work//nofile`: `No such file or directory`, 127 | `/work/nofile`, `/work/d/nofile`, `/work/nofile` |
| `bash -c 'exec .//d'` | `/work//d: Is a directory`, 126 | `/work/d: …` |
| `./cre`, `#!/bin/bash -e` + CRLF (bash -c, sh -c, typed) | `/bin/bash: -\r: invalid option`, 1 | `./cre: Not implemented: child_process.bash.invocation (-\r)`, 1 |
| `./crsp`, `#!/bin/bash \r` + CRLF | `/bin/bash: \r: No such file or directory`, 127 | `./crsp: \r: No such file or directory`, 127 |

- The directory's word is bash 3.2's (`command-miss.ts:51`), pinned by
  `command-resolver-discovery.test.ts:220` from the frozen bash 3.2.57 reference; bash 5.x prints
  strerror. A fix rewrites that row to bash 5.3's answer first (red).
- `exec`'s miss names `resolve(cwd, name)` (`command-miss.ts:65`), which folds `//`; bash joins
  the cwd and the name as written minus a leading `./` (`..` kept in both). The file that exists but
  does not start is named as bash since #2319 (`sh-file.ts`); the miss and the directory are not.
- The CR rows: Linux passes `-e\r` / `\r` to `/bin/bash` as one argument. rifty's bash reads `-\r` as
  an option it lacks (`bash-program.ts:121-125`, a named refusal of `backlog/shell/bash-program`'s
  «other invocation options»); for `\r` as the file it names the script where bash prints its own
  `$0`, `/bin/bash` (`bash-program.ts:196-198`, `name`). bash's
  answer to an invalid option is known, so the refusal is not the only honest reply.

Reach: a CRLF script with `#!/bin/bash -e` or a trailing space (Windows checkouts), typed or
`exec`ed; a mistyped directory. All loud, none runs the wrong program.

## Reproduce

`reference/shell-probe-2027-01-02/repro.md`: cases `bash -c …`, `sh -c …` of `cases.sh` and `cases.json`.

## Challenge

challenge: 2027-01-02 — finding capture; no premise critic (README §Challenge)
