---
area: shell
status: draft
title: "sh executor: known differences from dash"
created: 2026-12-18
why: "the sh-file executor (ADR-0618) runs pnpm/cmd-shim launcher forms as dash and refuses what is outside its tables; these readings inside the tables still differ from dash, declared rather than silent"
sources: [packages/shell/tests/script-execution.test.ts, packages/shell/tests/sh-line-exit.test.ts, tests/integration/shell-argv-as-written.test.ts, packages/shell/tests/script-file.test.ts, packages/shell/tests/path-and-exec-file.test.ts, docs/public/compat/shell.md]
code: [packages/shell/src/script-execution.ts, packages/shell/src/shell.ts, packages/shell/src/script-commands.ts, packages/shell/src/child-commands.ts, packages/shell/src/command-resolver.ts]
---

## Ceiling

| Class | Authority | Loud drift anchor | Kill condition |
|---|---|---|---|
| `platform-gap` (sh files run as dash only for pnpm 11.5.2 / cmd-shim 7 launcher forms and the executor's tables) | ADR-0618; compat `shell.md` «Shell file execution» ⚠️ | pinned rows, the live reading (dash 0.5.12, Node 24.16.0) next to rifty's: `script-execution.test.ts` «declared differences from dash», `script-file.test.ts` «declared differences from Node», `tests/integration/shell-argv-as-written.test.ts` `DECLARED`, `path-and-exec-file.test.ts` «the typed line looks up physically» (its declared row) | the last shell PR: each row below fixed (its pinned row deleted), compat ✅ |

## Differences (probe = the pinned row of the same name)

- **A file without its interpreter shadows a program on `PATH`**:
  `PATH=shadow:$PATH; echo a | sed s/a/b/` with `shadow/sed` `#!/no/such/interpreter`.
  dash searches on and prints `b`; rifty stops there → `shell.script.external-command`.
- **dash's own variables**: `PS1` `$ `, `PS2` `> `, `PS4` `+ `, `OPTIND` `1`, `PPID`, `IFS`
  ` \t\n` are unset in rifty.
- **dash's `PATH` when the environment has none**: dash sets
  `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`. rifty leaves `PATH` empty and
  searches `/bin:/usr/bin` (`command -v sed`: `/bin/sed`, dash `/usr/bin/sed`).
- **Environment names**: dash drops a name that is no variable name (`a-b`). rifty passes it
  on at `exec`.
- **A file without the execute bit**: it starts, and `PATH` finds it. dash gives 126
  `Permission denied` or skips it. `[ -x ]` reads the bit.
- **An empty substitution**: `false; x=$(); echo $?` prints 0 in dash, 1 in rifty (the
  status before it).
- **A line number inside backticks**: dash counts from the backtick body (`1:`); rifty counts
  from the file (`4:`).
- **The machine's files**: only its programs and `/bin`, `/usr/bin` are in rifty's file
  system. `[ -e /dev/null ]` and `[ -d /usr/sbin ]` are 1 (dash 0); `exec sh /bin/sh` cannot open
  it (dash reads the binary: a syntax error, 2).
- **spawn's errors** (`ChildCommandLookup` carries ENOENT/EACCES only): through a file
  (`./tool/.`, `./node_modules/.bin/a/`) Node gives `ENOTDIR`, rifty `ENOENT`; a link loop (`./loop`) Node `ELOOP`, rifty
  `ENOENT`; a loop on `PATH` before a match (`PATH=lp:.`) Node `ELOOP`, rifty starts the match.
- **A diagnostic after a line continuation names the command's line** (`x=7 \⏎exit bad`,
  `x=7 \⏎exec ./absent`): dash names the line the simple command starts on (`./test.sh: 2: …`),
  rifty the command word's (`3`). Main's too, for `exec` (PR t3/sh-line-exit review). Pinned
  `script-execution.test.ts` «a line number after a line continuation».
- **`sh -c` without a line** (`spawn('/usr/bin/sh', ['-c'])`): dash `/usr/bin/sh: 0: -c requires
  an argument`, rifty `sh: 0: …` (main's too).
- **A file gone between the lookup and the open**: rifty rejects with the path's `ENOENT`
  (`opens the file it was given`); dash prints `cannot open`, 2.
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
- **Node options on a `#!` line** (`env -S node --no-warnings` M5, `-S node -C prod` N1): a spawn
  refuses those other than `-r`/`-C` by name (`child_process.spawn.node-option`, compat process.md);
  typed, the Workbench's node keeps its named gaps for any (`workbench.node.preload-context`, `node:
  bad option`, 9; pinned workbench-project-runtime.test.ts «typed node file with node options in its
  #! line»); Node runs them.
- **A node file named `-v` found on `PATH` `:…`** (K1): Linux execs node with `-v` as written and
  node prints its version (v24.16.0). A spawn: node takes it as its option, as Node, printing rifty's
  node version (v24.0.0, `process-identity.ts`); typed and in a `sh -c` line the file runs (main
  alike; pinned workbench-project-runtime.test.ts «typed node file named -v»).
- **The `exec` route opens its target twice**: the script executor reaches it, then the Worker
  (`node-entry-sh.ts`, `execTarget`) looks up the admitted physical path again to open it (no name
  search; Decision 172). Kill: `ScriptEnd` carries the found lookup, as `ChildCommandIo.spawn` does.
- **`echo` in a `sh -c` or npm line** is bash's: `echo "a\tb"` prints the backslash (dash a tab),
  `echo -e x` prints `x` (dash `-e x`). Pinned `sh-line-exit.test.ts` «declared differences».
- **`! ! true` in a `sh -c` line** runs (dash: a syntax error, 2); a syntax error there is status 1
  with rifty's words (dash 2). Same row.
- **`echo .*` in a `sh -c` line** omits `.` and `..`, as bash 5.3; dash lists them.
- **Globs in a `sh -c` or npm line** match as bash: `[^a]` negates (dash: `^` or `a`), `?` takes a
  character (dash a byte: `caf?.js` misses `café.js`). Pinned `sh-line-exit.test.ts` «declared
  differences».
- **`cd nope` in a `sh -c` line** is status 1 in bash's words (dash 2, `can't cd to`). Same row.
- **`source x` in a `sh -c` line** is refused by name (dash: no such program, 127).
