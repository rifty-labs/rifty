---
area: shell
status: draft
title: "sh files and sh -c lines: known differences from dash"
created: 2026-12-18
why: "a sh file and a `sh -c` line run as dash's (ADR-0618); these readings still differ, declared rather than silent"
sources: [packages/shell/tests/script-execution.test.ts, packages/shell/tests/sh-line-exit.test.ts, tests/integration/shell-argv-as-written.test.ts, packages/shell/tests/script-file.test.ts, packages/shell/tests/path-and-exec-file.test.ts, docs/public/compat/shell.md]
code: [packages/shell/src/runner.ts, packages/shell/src/shell.ts, packages/shell/src/child-commands.ts, packages/shell/src/command-resolver.ts]
---

## Differences (probe = the pinned row of the same name)

- **A syntax error runs nothing**: dash runs the lines above it. Text and status 2 are dash's.
  `sh-line-exit.test.ts`.
- **dash's own variables**: `PS1` `$ `, `PS2` `> `, `PS4` `+ `, `OPTIND` `1`, `PPID` read as unset.
- **Environment names**: dash drops a name that is no variable name (`a-b`). rifty passes it on.
- **A file without the execute bit**: it starts, and `PATH` finds it. dash gives 126
  `Permission denied` or skips it. `[ -x ]` reads the bit.
- **Line numbers**: inside backticks dash counts from the backtick body (`1:`), rifty from the file
  (`4:`); after a line continuation (`x=7 \⏎exit bad`) dash names the line the command starts on,
  rifty the command word's.
- **The machine's files**: only its programs and `/bin`, `/usr/bin` are in rifty's file
  system. `[ -d /usr/sbin ]` is 1 (dash 0); `exec sh /bin/sh` cannot open it (dash reads the binary:
  a syntax error, 2). `readlink -e /usr/bin/test` finds nothing, `[ -x /usr/bin/test ]` is 0.
- **`cmd 2>&9`** with 9 closed: rifty says `9: Bad file descriptor`, dash nothing (it closed fd 2
  first); the status is 2 in both.
- **`echo a >&$n`**, `$n` no digit (`03`, `x`): dash's `Syntax error: Bad fd number` ends the shell;
  rifty's fails the command, status 2.
- **`command exec 1>&- 3>&9`**, a later redirect failing: dash keeps the ones before it (fd 1 stays
  closed), rifty and bash none.
- **A program ended by a signal**: the status is dash's (143), its word on stderr (`Terminated`) is
  not written. A program `exec` ran as a child (`exec node -e …`, `exec node app.js 2>&1`) and lost
  to a signal: 143, Linux the signal itself.
- **`command -v`**: a directory by a name with `/` (`command -v ./d`) is 127, dash prints it. In the
  per-file OPFS layout (`FsStat.modeKept`) every sh's passes over a file whose `#!` interpreter is missing,
  dash prints it. A `Shell` with `binSh` and no `shName` (public API, no rifty host) ends a miss with 1,
  dash 127.
- **An fd above 2 stays in the shell that opened it** (`sh -c 'echo x >&3' 3>&1`).
- **Globs** match as bash: `[^a]` negates (dash: `^` or `a`), `?` takes a character (dash a byte:
  `caf?.js` misses `café.js`), `echo .*` omits `.` and `..`.
- **`exec node <option>`**, `exec node` with a program on stdin, `exec` of a node or sh file with a
  redirect of fd 0–2 in force (`exec node app.js >>log 2>&1`): a child of the sh, which ends with
  it, not the sh's own process: `process.pid` is another. A redirect needs `Replaced` to carry the open descriptors into
  the Worker's `process.stdin`/`stdout`/`stderr`.
- **Ctrl-C at a program such an `exec` runs as a child**, and at any `exec` in a `sh -c` a program
  started (`spawn(line, { shell: true })`, a script of the original npm): the sh dies of the key,
  whatever the program makes of it. `terminal-signals.spec.ts`, not in it as they are red:
  `./log.sh && echo OUT` (`exec node levels.cjs direct n 2>log`) and `npm run -s become && echo OUT`
  (`exec node levels.cjs direct n`): Linux prints `L1 got SIGINT`, `L1 exit 0`, `OUT` and ends with 0;
  rifty prints no `OUT`, the line ends with SIGINT.
- **spawn's errors** (`ChildCommandLookup` carries ENOENT/EACCES only): through a file
  (`./tool/.`, `./node_modules/.bin/a/`) Node gives `ENOTDIR`, rifty `ENOENT`; a link loop (`./loop`) Node `ELOOP`, rifty
  `ENOENT`; a loop on `PATH` before a match (`PATH=lp:.`) Node `ELOOP`, rifty starts the match.
- **`sh -c` without a line** (`spawn('/usr/bin/sh', ['-c'])`): dash `/usr/bin/sh: 0: -c requires
  an argument`, rifty `sh: 0: …`.
- **A file spelled as a directory, typed in the terminal** (`./node_modules/.bin/a/`): the terminal
  reports it as bash does, 126 `Not a directory`; dash 127 `not found` (row `C3/typed`).
- **`node ../up.cjs` from a cwd through a link** (spawn, typed): runtime-js joins the entry with the
  logical cwd and runs the root's `up.cjs`; Node the physical cwd's (`real/up.cjs`). Owned by
  `shell/cwd-through-link-physical-dotdot` (pinned row `runtime-js/src/internal/node-entry-path.test.ts`).
- **A typed node file without `-S` words from a cwd through a link**: the terminal hands it to the
  host's node in the logical cwd (its `process.cwd()` `<root>/lnk`); Node, a spawn, a `sh -c` line and a `#!` line
  with `-S` words: the physical one. Owned by `shell/cwd-through-link-physical-dotdot` (row «a node
  file started from a linked cwd», `tests/integration/shell-started-once.test.ts`).
- **A regular `#!…node` file in `.bin`, typed** (E3 typed): the Workbench hands a file inside
  `node_modules/.bin` to its launcher, which refuses one that is no link or launcher shim
  (`runtime-js.bin-launcher`); Linux runs it as node (pinned `runtime-js/src/builtins/node-entry.test.ts`).
- **A node file named `-v` found on `PATH` `:…`** (K1): Linux execs node with `-v` as written and
  node prints its version (v24.16.0). A spawn: node takes it as its option and prints the same; typed and in a `sh -c` line the file runs (main
  alike; pinned workbench-project-runtime.test.ts «typed node file named -v»).
- **`$(…)` in `PS4`** (`sh -c`) runs; dash 0.5.12 itself fails to read it (`Syntax error: end of file
  unexpected`) and prints `PS4` as written.
- **`command eval`, `command .`, `command local`** (`sh -c`): dash gives each a scope of its own for
  `local`; here it is the function's, and outside one an error.
- **`X=1 f`, or an exported `local X`, with `unset X` and `X=2` in `f`** (`sh -c`): `X` stays exported in
  dash. `unset -fv X`: dash takes the last letter, rifty `f`.
- **A program killed by a signal** (`sh -c 'node -p "process.kill(process.pid, \'SIGKILL\')"'`): dash prints
  `Killed`, `Terminated`, `Aborted (core dumped)`, … on its own stderr (none for SIGINT and SIGPIPE); rifty
  prints nothing. The status is dash's, 137. Pinned: `npm error Killed` of an install script, `said` in
  `tests/browser-unit/fixtures/npm-fallback/scripts.ts` (cases `bad`, `own-killed`).
