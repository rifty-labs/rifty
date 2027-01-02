---
area: shell
status: draft
title: Builtins a line still refuses (`type`, `umask` …) run as the shell's
created: 2026-12-09
why: "`type` and `read -n 1` refuse the whole line by name where bash and dash run it"
sources: [docs/public/compat/shell.md, docs/backlog/shell/shell-script-support-surface.md]
code: [packages/shell/src/line-builtins.ts, packages/shell/src/builtin-options.ts, packages/shell/src/command-names.ts, packages/shell/src/commands/cd.ts]
---

## Context

The names: `MISSING_BUILTIN_NAMES`; the options: `OPTIONS`, `SET_LACKS` in `builtin-options.ts`. A
refusal comes before the line runs, so `type x || b` never takes the wrong branch. Recorded agent
commands use `type` and `trap` most.

Line builtins run before command lookup, so `hasCommand('[')`/`commandNames()` do not list them
(ADR-0362's one inventory: open).

Remaining for `trap` (2026-12-27; bash 5.3.9 and dash 0.5.12, each on a PTY):

- Signals beyond INT and EXIT (`trap … EXIT INT TERM` is refused whole), bash's `-l`, `-P`, `--help`.
  A refusal leaves the traps as they were; a redirect of that command has opened its file by then.
- `trap '' INT; sh f.sh` in COI: the file's Worker does not know that INT is ignored and dies of the
  key. `sh -c` does. Needs the disposition in the Worker's launch.
- `run.stop()` of a no-COI command runs no action: the shell is cancelled, only a `node` with a
  SIGINT listener hears it (`no-coi-project-command.ts`). `trap 'rm lock' EXIT; echo > lock; sleep 60`
  stopped leaves `lock`.
- A script line of the built-in npm (`runNestedShellCommand`) hears no key, and its `$$` is 1.
  `npm run lock` with `echo > lk.$$; trap 'rm lk.$$' EXIT; trap 'exit 4' INT; sleep 3`, Ctrl-C: npm 11
  with dash removes the file and ends with 4, rifty leaves `lk.1` and ends with 130. A normal end
  runs EXIT in both.
- `(sleep .1; kill -INT $$) & sleep 1; echo after`: `bash -c` prints `after`,
  `Shell.run(…, { last: true })` ends with 130. No `project.run` reaches it: that refuses `&`
  (`shell.background`).
- A typed `( )` whose pipeline ends of the key in its last stage alone (`node server.cjs | cat`):
  bash goes on in it, rifty ends the line.
- `spawn('sh', ['-c', 'kill -INT $$'])` in a Node program: `close` gets `(null, 'SIGINT')` in Node,
  `(130, null)` in rifty; `exec` and `spawnSync` the same. `kill -TERM $$` is right, and `sh file`
  ends a child by the signal (`runShFile`): `child_process-commands.ts` turns the shell's INT into 130.
- dash runs the last command of `$( )` or `( )` in place of that shell: after a key its program
  handled, `x=$(node a.cjs)` has the program's status in `$?`, in rifty 130.
- A typed builtin, `{ }` or `exec` with `> "$(sleep 5)name"` and no INT action: bash empties the file,
  then ends the line; rifty leaves it.
- Rare, seen in review (2026-12-27): SIGINT from `child.kill` cuts a builtin `sleep` of a `sh` with an
  action; `process.ppid` of a `node` in `( )` is `$$`; `xargs sh -c` with a key ends with 125, live
  130; typed `set -e`, `trap - INT $(…)`, `exec no$(…)` and `break $(…)` with a key.
- A typed `echo a | echo b > "$(trap 'x' EXIT; sleep 5)name"`: bash runs that EXIT, rifty does not.
- A typed `$(trap 'x' INT; …)`: bash runs no action there, rifty does.
- A typed `trap 'x' INT; y=$(sleep 9 &)`: after the key bash acts at once, rifty when `sleep` ends.
- `break` in an INT action leaves the loop's status 0, dash 130.
- A `( )` that TERM ends (`kill $!`): bash runs its EXIT, rifty does not.
- A `Shell` without a host's process table: a child `sh` does not find `$$` (`kill: No such process`).

Builtin help on a typed line (2026-12-27). `exit --help; echo after:$?` on GNU bash 5.3.9
prints help beginning with `exit: exit [n]`, then `after:2`, and ends with 0. In rifty's
`Shell.run`, `exit` in `line-builtins.ts` diagnoses `--help: numeric argument required` and
ends the line with 2. Outside EXIT, `exit x; echo after:$?` also ends the line with 2
where bash 5.3.9 diagnoses `x`, prints `after:2` and ends with 0.

`cd -e`, `cd -@` in bash (2027-01-02, review of #2321; GNU bash 5.3.9, `bash -c` from `d2`):
`commands/cd.ts:40-41` throws `NotImplementedError('shell.cd.-e')` / `('shell.cd.-@')`, `cd: Not
implemented: …`, 1, for every such line. bash takes `-e` with or without `-P` (`cd -e ../d`,
`cd -Pe ../d`: 0, moves; `cd -e ""`: `cd: null directory`, 1; `cd -Pe nope`: `cd: nope: No such file
or directory`, 1); `-@` is invalid on Linux (`cd: -@: invalid option` + `cd: usage: cd [-L|[-P [-e]]]
[-@] [dir]`, 2, the branch `cd.ts` already has for other letters). sh (dash) says `Illegal option -e`,
2, as rifty.

Counted 2026-12-24 (uses of a construct, one per line):

| | npm scripts of 337 repositories (10 767) | agents' commands (10 098) | `.sh` files of those repositories (303) |
|---|---|---|---|
| `trap` | 0 | 11 | 97, most `EXIT`; 10 in files without docker, python and the like |
| `$$` | 0 | 6 | 34 |
| `$!` | 1 | 30 | 24 |
| `kill` | 2 | 68 | 20 |
| `wait` | 4 | 1 | 10 |
| `cmd &` | 7 | 97 | not counted |
| `PPID` | not counted | not counted | 0 |
