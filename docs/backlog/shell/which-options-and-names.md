---
area: shell
status: draft
title: "`which` options, `which test`, dash's `command -p`, an unset `PATH` and a link to a machine program answer otherwise"
created: 2027-01-02
why: "`which -- tool` prints the file and exits 1, `which test` finds nothing, a typed line with `PATH` unset does not search the cwd: quiet wrong branches of `which x && …`"
sources: [docs/public/compat/shell.md, docs/backlog/shell/reference/shell-probe-2027-01-02/repro.md]
code: [packages/shell/src/commands/which.ts, packages/shell/src/line-builtins.ts, packages/shell/src/executable-file.ts, packages/shell/src/command-resolver.ts]
---

## Context

Found in the review of #2330 (B39 W), outside its scope; on main before it. Reference: the pinned
`ubuntu:24.04` of CI (dash 0.5.12-6ubuntu5, debianutils 5.17build1 `which`, coreutils 9.4) with GNU
bash 5.3.9 mounted; `/work` the cwd, `PATH=/usr/bin:/bin`, `bin/tool` a sh script. rifty main
bbd24cd9be, a bare `Shell` over `MemoryFsSync`: typed, `sh -c`, `bash -c` (rifty's `which` answers the
same in all three).

| Line | Reference | rifty |
|---|---|---|
| `PATH=/work/bin:/usr/bin:/bin; which -- tool` | `/work/bin/tool`, 0 (getopts ends at `--`) | `/work/bin/tool`, 1 (`--` a name it misses, `which.ts:22-31`) |
| `which -x`, `which -x tool` | stdout `Usage: /usr/bin/which [-as] args`, stderr `Illegal option -x`, 2 | nothing, 1 |
| `which` | nothing, 1 | `which: missing argument`, 2 (`which.ts:33-35`) |
| `which test`, `which [` | `/usr/bin/test`, `/usr/bin/[`, 0 | nothing, 1 (line builtins, no registered command) |
| `which cd` | nothing, 1 (no such program) | `cd`, 0 |
| `sh -c 'command -p -v ls'` (any `PATH`) | `/usr/bin/ls` (dash's own default path) | `/bin/ls` (`DEFAULT_PATH = '/bin:/usr/bin'`, `executable-file.ts:130`, used by `line-builtins.ts:413`; bash's `/bin/ls` is right) |
| `unset PATH; cd bin; command -v tool`, typed | `/work/bin/tool`, 0 (bash, no `PATH`: the cwd; read by `bash -c`) | nothing, 1 |
| `unset PATH; cd bin; tool`, typed | runs it, 0 (read by `bash -c`) | `tool: command not found`, 127 |
| `bash -c 'unset PATH; cd bin; command -v tool'` | `/work/bin/tool`, 0 | `tool`, 0 |
| `PATH=/work/bin; echo hi \| mycat`, typed (`bin/mycat` → `/usr/bin/cat`) | `hi`, 0 (read by `bash -c`) | `mycat: command not found`, 127; `sh -c` runs it |
| `PATH=/work/bin:/usr/bin:/bin; which mycat`, typed | `/work/bin/mycat`, 0 | `mycat`, 0 |
| `PATH=/work/bin; mytest -d /work/d` (`bin/mytest` → `/usr/bin/test`), any caller | 0 | 127; `which mytest` nothing, 1 |

- `-a` and `-s`, the options debianutils has, are named refusals (`which.ts:25-30`); any other
  word with `-` is read as a name. debianutils `which` is a sh script over `getopts as`.
- `which echo` / `which ls` print the name (`echo`, `ls`) where Linux prints `/usr/bin/echo`: declared
  (compat «Finding a command», `which.ts` header). `test`/`[` and `cd` break that rule both ways.
- The link rows: the bare `Shell` has no `/usr/bin`, so the link dangles. `sh -c`'s search and
  `which` take a missing program-dir path as rifty's command of that name (`command-resolver.ts:151`,
  `:225`); the typed search does not (`resolvePath`, `:246`), and `which` prints the command's name, not
  the link. `test` is a line builtin, no such command: nothing finds it (`/usr/bin/test -d d` is 127
  too, `/usr/bin/cat` runs). Not measured in the Workbench, whose `/bin`, `/usr/bin` mounts hold some
  programs (`sh-executor-dash-differences` «The machine's files»).

Not here, already recorded: `command -v ./d` of a directory in sh (`sh-executor-dash-differences`);
bash's spelling `./pick` / `first/pick` for an empty entry or one ending in `/`, and `which` of
`echo`… with a broken file first (`bash-path-search`); the terminal finds rifty's own command before
`PATH` (`bash-line-differences`).

## Reproduce

`reference/shell-probe-2027-01-02/repro.md`: the `which`, `command`, `PATH` and link cases of `cases.sh` and `cases.json`.

## Challenge

challenge: 2027-01-02 — finding capture; no premise critic (README §Challenge)
