# shell owner

The shell language and what a line of it runs (ADR-0618).

- **Reading**: `script-syntax.ts` (commands), `word-syntax.ts` (words), `script-tree.ts` (the tree both
  make). One parser for typed lines and bash processes (`bash-program.ts`, `ansi-c.ts`), `sh -c` lines and sh files (dash).
- **Running**: `runner.ts` (the tree), `expansion.ts` (words) with `arithmetic.ts`, `pattern.ts`,
  `brace-expand.ts`, `glob-expand.ts`, `bash-condition.ts` and `conditional-pattern.ts` (`[[ … ]]`); `fds.ts` (descriptors), `redirects.ts`, `shell-state.ts` (what a subshell copies).
- **Commands that change the shell**: `builtin.ts` (what they share), `line-builtins.ts`,
  `test-expression.ts` (bash's reading in `bash-test.ts`), `read-fields.ts`; the options refused by name:
  `builtin-options.ts`; `set -x`: `xtrace.ts`. Every other command: one file in `commands/`.
- **Jobs**: `jobs.ts` (a shell's list), `job-builtins.ts` (`kill`, `wait`, `jobs`), `processes.ts` (what a
  host's process table gives them).
- **Signals of a line's foreground**: `foreground-sh.ts` (a `sh` of its own realm, and a command that waits
  for a program: `inGroup`), `traps.ts`. Who starts programs, and how each ends by a signal:
  `tests/commands-that-start-programs.test.ts`.
- **Finding a program**: `command-resolver.ts`, `exec-commands.ts` (its package entry: `exec-commands-part.ts`), `executable-file.ts`,
  `program-dirs.ts`, `child-commands.ts` (lookup), `child-shell.ts` (lazy process handoff).
- **sh files** (the same parser and runner): `sh-open.ts` (opening and reading them; in every program's start, so no parser here), `sh-file.ts` (checking one, running a file by its `#!` line), `child-commands.ts` (their process).
- **The session**: `shell.ts`, `terminal-line-discipline.ts` (`cooked-input.ts`: what keys do), `language-service.ts`.

Not here: `node`, `npm` and other programs a host registers; the terminal's screen (terminal);
pipes, signals and processes (kernel, io).
