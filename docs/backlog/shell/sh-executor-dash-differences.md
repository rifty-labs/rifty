---
area: shell
status: draft
title: "sh executor: known differences from dash"
created: 2026-12-18
why: "the sh-file executor (ADR-0618) runs pnpm/cmd-shim launcher forms as dash and refuses what is outside its tables; these readings inside the tables still differ from dash, declared rather than silent"
sources: [packages/shell/tests/script-execution.test.ts, packages/shell/tests/script-file.test.ts, packages/shell/tests/path-and-exec-file.test.ts, docs/public/compat/shell.md]
code: [packages/shell/src/script-execution.ts, packages/shell/src/script-commands.ts, packages/shell/src/child-commands.ts, packages/shell/src/command-resolver.ts]
---

## Ceiling

| Class | Authority | Loud drift anchor | Kill condition |
|---|---|---|---|
| `platform-gap` (sh files run as dash only for pnpm 11.5.2 / cmd-shim 7 launcher forms and the executor's tables) | ADR-0618; compat `shell.md` «Shell file execution» ⚠️ | pinned rows, the live reading (dash 0.5.12, Node 24.16.0) next to rifty's: `script-execution.test.ts` «declared differences from dash», `script-file.test.ts` «declared differences from Node», `path-and-exec-file.test.ts` «declared: the typed line looks up lexically» | the last shell PR: each row below fixed (its pinned row deleted), compat ✅ |

## Differences (probe = the pinned row of the same name)

- **A file without its interpreter shadows a program on `PATH`**:
  `PATH=shadow:$PATH; echo a | sed s/a/b/` with `shadow/sed` `#!/no/such/interpreter`.
  dash searches on and prints `b`; rifty stops there → `shell.script.external-command`.
- **dash's own variables**: `PS1` `$ `, `PS2` `> `, `PS4` `+ `, `OPTIND` `1`, `PPID`, `IFS`
  ` \t\n` are unset in rifty.
- **dash's `PATH` when the environment has none**: dash sets
  `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`. rifty leaves `PATH` empty and
  searches `/bin:/usr/bin` (`command -v sed`: `/bin/sed`, dash `/usr/bin/sed`).
- **Environment names**: dash drops a name that is no variable name (`a-b`) and keeps
  `__proto__`. rifty passes `a-b` on at `exec` and loses `__proto__`.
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
  (`./tool/.`) Node gives `ENOTDIR`, rifty `ENOENT`; a link loop (`./loop`) Node `ELOOP`, rifty
  `ENOENT`; a loop on `PATH` before a match (`PATH=lp:.`) Node `ELOOP`, rifty starts the match.
- **The file's place after an interpreter** (an env chain `#!/usr/bin/env <cwd>/interp`, `env -S
  node runner.cjs`), on `exec`, spawn and the typed line: the kernel hands on the pathname as written
  (`./script`, `./linked`, `./main`), rifty the reached file (`<cwd>/script`, `<cwd>/main`). Rows: «an
  env chain by path / on PATH / through a link», «env -S node with a script» (`script-execution.test.ts`),
  «spawn of a link to an env chain» (`script-file.test.ts`).
- **`sh -c` without a line** (`spawn('/usr/bin/sh', ['-c'])`): dash `/usr/bin/sh: 0: -c requires
  an argument`, rifty `sh: 0: …` (main's too).
- **A file gone between the lookup and the open**: rifty rejects with the path's `ENOENT`
  (`opens the file it was given`); dash prints `cannot open`, 2.
- **A typed line's, `env`'s and `#!/usr/bin/env`'s lookup is lexical** (main's
  `command-resolver.ts`; the script executor, its `exec` and spawn walk physically). First in 2b.
  - `PATH=bin:…` (`bin → node_modules/.bin`), `a`: dash `$0` `bin/a`, rifty `<cwd>/bin/a`.
  - `PATH=bin/../.bin:…`, `a`: dash `bin/../.bin/a`; rifty `<cwd>/node_modules/.bin/a` (the upward
    `.bin`), 127 for child_process's `sh -c` line.
  - `./node_modules/.bin/a/` (a file with a trailing `/`): dash 127 `not found`; rifty's resolver
    hands it to node (the pinned row reads that handoff), whose start then fails `ENOTDIR`.
  - `#!/usr/bin/env ./deep/../t2` (`deep → sub/inner`): dash runs `sub/t2`, rifty 127 `No such
    file or directory`.

## First in 2b: what a program sees, built once as the kernel builds it (Decision 167)

Decided, not a question: a `#!` file's argv is built once, as Linux `execve` + the interpreter build
it — the pathname as written (the caller's spelling, `entry/name` on `PATH`) goes into `$0` / `$1` /
node's `argv[1]` (`resolve(getcwd, spelling)`) unreplaced; the physical path is only opened. One
builder for `exec`, spawn and the typed line, together with the typed-line resolver (lexical item
above). Not in PR 2: its head keeps no row worse than main (Decision 167 table).

Red rows = the probes of
`/home/user/rifty-npm-pnpm-research/shell-scripts/review-r7/table/` (`measure.mts`, `table.md`;
dash 0.5.12, Node 24.16.0) that differ at 91f66f126:
- an interpreter's file in an env chain or `env -S` (the file's place after the interpreter is the
  physical path): G1 `./script`, G2 `script` on `PATH`, G3 `./linked`, H1 `env -S node runner.cjs`
  — exec, spawn, typed;
- the typed line's lexical lookup: A1/A2/B2 (`/bin/sh`, `./shlink` absent), C1/C2 (`$0` absolute),
  C3 (`a/`), E1–E3, M3 (a relative entry from the logical cwd), L1 (`#!/usr/bin/env ./deep/../t2`,
  also exec and spawn);
- a relative node entry from a linked spawn cwd (`node ../up.cjs`, E4 spawn, typed): runtime-js joins
  it with the logical cwd (with `shell/cwd-through-link-physical-dotdot`);
- K1: a file named `-v` found on `PATH` `:…` is handed to node as `<cwd>/-v` (Node: `-v`, the
  version).
