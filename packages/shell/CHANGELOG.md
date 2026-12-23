# @riftydev/shell — Changelog

## [Unreleased]

- `head -5`, `tail -5`, `tail +5` and the attached, clustered and long forms (`-n5`, `-qn 5`, `-5c`, `--lines=5`, `-n 1k`, an option after the file) read as GNU coreutils 9.7; `tail -20f` and the other options of following are refused by name. Both print the file's own bytes (a BOM and bytes that are not UTF-8 stay).
- `echo ---`, `echo "- item"`, `echo -x` print as typed, as bash; they were refused.
- Imports io's `internal/primitives` where nothing in the chunk takes a stream value, so bundlers keep io in one file per stage (ADR-0620). Unchanged behavior.
- `@riftydev/shell/child-commands` also exports `ShellCommandLifecycleError` and the `CommandContext` type (same class as the root export): a host that names them loads no `Shell`.
- Exec lookup apart from the shell: `exec-commands.ts` (`execCommands(shell)`, `createExecChildCommands(options)`) finds and starts a file as `execvp` does (`#!` line, `PATH`, the runtime's programs) and imports only the shell's command names; `createShellChildCommands` is it with this shell as `sh`, behavior unchanged. Without the shell (`createExecChildCommands`), `/bin/sh` by any spelling, a file sh would run and a command of sh (`ls`, `npx` …) refuse with `NotImplementedError` naming the `shell` capability and what it does not lift (with it, sh answers as stock does, which refuses some invocations and a sh file outside a COI Worker; a command of sh runs through `sh -c`); a file, a `PATH` name, `node`, ENOENT, EACCES and the npm image's `npx` answer as with it. sh's preflight and the typed shell's run of a file moved from `executable-file.ts` to `sh-file.ts`. Internal: no new package export.
- A `sh -c` line's Shell (`shName`) reads an unset `PATH` as dash's default, not exported, as a `/bin/sh` Shell does: a built-in `npm run` script after `env -u PATH`.
- Take `@riftydev/vfs` values from `/internal`, which links no OPFS code: a no-COI owner without OPFS storage requests none.
- `TerminalLineDiscipline.takeUnread()` hands what no reader took (lines, the pending line, an EOF mark as NUL, raw bytes; acks writes held past the bound), as readline reads n_tty's queue at its ICANON-off switch. The constructor's `typedAhead` holds input typed before the run as one unechoed line (n_tty's ICANON-on switch).
- `exit` in a `sh -c` line (npm scripts, `child_process`, a typed `sh -c`) runs as dash's: `npm test` in an `npm init -y` project prints its message and exits 1. Its operand is read as dash reads it, in sh files too (`Illegal number`, status 2). `:` runs (status 0). In a `sh -c` line both are dash's special builtins: a prefix assignment on `:` persists, and a failed redirect on either ends the line with status 2. `exit` typed at the terminal is still refused.
- `StdinReader` states its end: once ended, every read resolves `null`; a terminal's `^D` is `null` for one read only (the kernel input no longer latches it).
- `StdinReader.read(signal, length)`: the terminal line discipline gives a read at most `length` bytes and keeps the rest of the line for the next read (n_tty).
- `sh` run as a child program passes its terminal (size, resizes, mode channel) to its stages and their children (ADR-0619 amendment).
- A started program sees the pathname as written, built once as the kernel builds a `#!` file's argv: an env chain's or `env -S node <script>`'s file place, `$0` of a sh file found on a relative `PATH` entry, node's `argv[1]` and `process.cwd()` from a cwd through a link, also in a `sh -c` line (node gets its argv as written in its physical cwd and finds its script itself, `-S node -C <x> <file>` included). The typed line, `env` and `#!/usr/bin/env` walk a path or `PATH` candidate physically, as `execve` (`#!/usr/bin/env ./link/../f`, `PATH=x/../.bin`, `../x` from a linked cwd), and a typed path to `/bin/sh` (or a link to it) runs this machine's `sh`, its diagnostics named by that path (also in a `sh -c` line, which hands runtime-js what it found, no second search); `which` prints a `PATH` hit as found (`entry/name`, `./name` for an empty entry).
- `TerminalLineDiscipline`: the terminal's line discipline for a run (ADR-0619) — cooked as a byte-level port of Linux n_tty with IUTF8 (echo, ECHOCTL `^X`, erase per UTF-8 character, `^W` alphanumeric words, `^U`/`^R`/`^V`, tab erase, ICRNL, `^D` flush/EOF, `^C` echo + flush + interrupt, 4096-byte line overflow), raw passes bytes; past 65 536 slots held unread (released bytes, the pending line, a `^D` EOF mark, the input end) the writer waits, acks in order; a read takes at most 65 536 bytes; `end()` releases a pending line before EOF; a mode switch clears the line marks as n_tty (an unread `^D` mark reads as NUL in raw mode; back in cooked mode unread input is one line, a trailing NUL dropped); `abort()` drops the pending line, and a write whose own INTR aborts stops there and fails its ack; `^Z`, `^\`, `^S` are loud refusals. `CommandContext.terminalInput` reaches a stage only when its stdin is the terminal (not a pipe or `<` redirect). `StdinReader.read(signal)`: an aborted signal withdraws the read. `mouse-demo` sets raw mode while it reads, refuses non-terminal stdin.
- INTR drops its write's unflushed echo and a raw/cooked switch drops a pending `^V`, as n_tty. A `^S` refusal follows the echo of the keys before it.
- `sh -c <line>` runs its line on the command's terminal stdin too: a program it starts from a typed line reads the terminal (TTY, raw mode), as Linux.
- A `#!/bin/sh` file (or `sh [+e|+x|-|--] file args`) runs as Linux dash when the host can start a sh process: the lookup returns `{ kind: 'sh', argv }` (`argv[0]` = `$0` as spelled) and `Shell` hands it to the new `execSh` option. The script runs dash builtins and hands off with `exec`; admitted = generated: each command's table (forms × operand alphabets) is checked on its exact words, in preflight when literal, else when reached. Syntax, builtins, constructs and literal forms outside the tables refuse in preflight, nothing run; a command's words expand first, then another program (`shell.script.external-command`) or words outside its table refuse by name, the command unstarted; `exec`, `sh file`, `command -v`, `test` and the child lookup reach a file through one physical resolver on the VFS (links followed, `..` after a link physical; dash's 127/126 and messages; node or a sh file takes the process, another program refused); the target is resolved once and travels as a pair: the physical file or machine program that runs (`ScriptEnd.target`, no second lookup by name or `PATH`) and what it sees (`$0` as spelled, node's `argv[1]` resolved against the physical cwd as Node, sh's argv[0] via the lookup's `argv0`, the words); a link loop on `PATH` is passed over. A typed line's, `env`'s and `#!/usr/bin/env`'s lookup stays lexical, and an interpreter (env chain, `env -S`) gets the reached file in the file's place (declared). Declared ceiling (compat ⚠️): the known differences from dash are pinned and listed in `backlog/shell/sh-executor-dash-differences`; a file without the execute bit still runs. Without `execSh` it is `shell.script.host`.
- `Shell` with `execSh` has `sh`: options parsed once; `sh file` starts the sh process, `sh -c <line>` runs the line in a fresh shell on the command's terminal (its cancel, TTY, size); `env sh file` finds it.
- `spawn`/`execFile` of a path with `..` after a link (`dir/../prog`) walks it as `execve` and runs what Linux runs (was `ENOENT`); parity `child_process/exec-file-path-dotdot-after-link`.
- Preflight executable shell files before effects. Report syntax errors or the first unsupported construct. Parsed scripts still stop at `shell.script.execute`.
- `git stash` reports empty stacks, invalid selectors and overwrite refusals with Git 2.43’s messages and exit codes. Conflicting merges stop before changing files.
- Git can switch branches, restore files and merge at the project mount without requesting removal of the mount itself.
- Terminal command discovery and completion include files on PATH, including linked CLIs.
- `which` respects inline PATH assignments. In original npm mode, `#!/usr/bin/env npx` searches PATH for the npx executable.
- `git add`, `git add -u` and `git commit -a` stage tracked changes under ignored paths, including edits and deletions of files added before their first commit.
- Allow hosts to supply npx through PATH in terminal and child shells.
- `shellCommandExitCode`, `ProcessExit` and `ProcessExitSignal` are re-exported from `@riftydev/io`; same names, same behavior.
- Expand single-segment argument globs from the correct directory and keep the prefix, including `/*` and `"$UNSET"/*`. Match and sort Unicode names as GNU bash under `C.UTF-8`.
- Honor quotes and escapes per character in patterns and assignment names. The public token shape stays unchanged.
- Filter `*/` to directories and directory links. For a slashed link, `cp -r` copies the directory and `mv` refuses the move. `rm f/` preserves regular files.
- Refuse glob words containing unquoted field separators before dispatch (`shell.word-splitting`). Quote the variable to keep its spaces literal.
- `cp` and `mv` protect same-file operands and symlinks copied or moved onto their targets, including after `cd` through a link. Directory targets stay fixed across operands. If `mv` moves or replaces its working directory or an ancestor, later relative sources fail with `shell.mv.moved-cwd` and absolute sources continue. `cp -r src/. dist` copies directory contents and `mv` refuses final dot sources. `-n` preserves existing files and links, rechecks after a guard wait and merges missing children with `cp -rn`. Recursive `cp` keeps copying siblings after a refusal and exits 1.
- Shell display flushes incomplete UTF-8 characters in stream arrival order on exit and worker failure, without emitting empty chunks for partial writes.
- The empty operand `""` names nothing, as GNU coreutils and git: `rm -rf "$UNSET"` no longer removes the cwd; `git rm -rf ""` / `git add ""` / `git restore ""` / `git checkout` / `git reset` / `git init ""` / `git clone … ""` / `git apply ""` reject empty pathspecs and paths as git instead of acting on the worktree (while `git init --template ""` keeps working); every path-taking command answers as GNU (`wc`: `invalid zero-length file name`; `mv f ""`/`mv d ""`/`mv -n` as coreutils; `tail -n 0`/`-c 0` exits 0 without opening; `basename ""` prints an empty line). `cp -r DIR ""` (GNU merges children into cwd) throws `NotImplementedError('shell.cp.empty-dest-directory')` with no mutation intent.
- `rm` builds one per-operand plan before `guardOperands` so declared intents match removed paths (including in workbench `createProjectTerminalNamespace`), and `rm -r`/`rm -rf` preserves `/` by default (`--preserve-root`, refusing `rm -rf /`, `rm -rf //`, `rm -rf "$UNSET/"` as coreutils 9.4; `--no-preserve-root` throws `NotImplementedError('shell.rm.--no-preserve-root')`).
- `ls` exits 2 for an operand it cannot access, as GNU.
- Builtins carry symbolic links and permission bits (ADR-0596), as GNU coreutils 9.4 / findutils 4.9 / grep 3.11: `ls -l` shows the type, mode bits and `-> target`, `--color` adds the ln/ex/su/sg/tw/ow/st classes; `find -type l`, links never descended (`-H`/`-L` refused by name); `grep -r` skips links in the tree, `grep -R` follows them with loop warnings; `cp` follows a link without `-r`, copies it as a link with `-r`, creates `mode & ~umask` and gains `-p`; `rm` removes a link, never its target; `realpath` follows links and takes `..` physically.
- A `node_modules/.bin/<name>` link (as npm writes it) runs and is listed as a command; the executor gets the `.bin` path, as bash passes a PATH hit.
- An injected `fileSystem` is wrapped in a link-following view, so a raw store never answers `ELINK` to a command.
- `ls`/`realpath` print only a path walk's errno (`ENOENT`, `ENOTDIR`, `ELOOP`, `EACCES`); any other VFS error (a project mount collision) propagates with its own message.
- A `..` after a link is taken physically, as Linux: `cat link/../f`, `> link/../f`, `< link/../f`, `cp`/`mv`/`rm`/`touch`/`mkdir`/`ls`/`find`/`grep`/`head`/`tail`/`wc`, globs, tab completion and `./link/../bin` reach the link target's parent (were collapsed lexically: the link's own directory). `cd` keeps bash's logical PWD (`cd link/..` stays put) but, as bash, refuses `cd dangling/..`, `loop/..`, `file/..` with the walk's errno.
- `rm -r x/..` / `rm -r .` refuse as coreutils ("refusing to remove '.' or '..' directory"); `rm -f` ignores only a missing operand (`ENOENT`/`ENOTDIR`), a link loop is reported; `head`/`tail`/`< file`/`find` print the walk's errno (`ELOOP`, `ENOTDIR`), not always "No such file or directory".
- `git add <dangling link>` adds the link (120000, blob = target) as git does; was "pathspec did not match any files" (the existence check followed the link).
- `git mv` renames the entry (rename(2), as git): a link stays a link, the mode stays; was read + write + rm (a link became a file, a 0o600/0o755 file became 0o644).
- `cat`/`head`/`tail`/`wc`/`grep`/`< file`/`find`/`grep -r` keep a trailing `/` or final `.` on an operand as Linux does (a directory asked for there, a link followed): `cat f/` is `Not a directory`, `cat link/` `Is a directory`, `find link/.` walks what the link names; was the slash dropped (`cat f/` printed `f`). `wc` on a directory prints its `0` row after the error, as GNU.
- `git revert` restores each entry as the parent's tree holds it, mode included: a deleted link comes back a link (was a regular file holding its target), an executable 100755; reverting a link's retarget or add works (was `git.revert.conflict`, the worktree read through the link). An entry HEAD holds with another mode than the commit left is a conflict (`git.revert.conflict`), as before for bytes.
- `@riftydev/shell/child-commands`: `createShellChildCommands()`, the executor a host installs into runtime-js (ADR-0595): `sh -c <line>` runs this shell, other names are found as `execvp` finds them.
- A bare command name is searched on the command env's `PATH` before the upward `node_modules/.bin`.
- A file runs by its `#!` line: node (`env node`, `…/node`); `env <program>` runs `program` found on `PATH` with the file as its argument, `env <missing>` and an absent interpreter exit 127; a `#!/bin/sh` or `#!`-less file throws `NotImplementedError('shell.script-file')` (was: run as a Node entry).
- `ShellCommandLifecycleError` lives in its own module (same export).
- A POSIX builtin the shell lacks (`exit`, `export`, `set`, `unset`, `test`/`[`, `.`/`source`, …) as a command name throws `NotImplementedError('shell.builtin')` before the line runs (was: `command not found`, 127).
- `createShellChildCommands`: `sh -c` finds bare names as dash does (`binSh: true`, new `Shell` option): `PATH` only, past a file whose interpreter is absent; `sh`/`/bin/sh`/`/usr/bin/sh` in the line is the executor's sh again (`sh file` its named refusal, was 127); a `#!…node` file is a `{kind: 'node'}` lookup; the shell's own commands looked up as programs (`ls`, `git`, `env` …) are `NotImplementedError('child_process.spawn.shell-command')`.
- Special parameters (`$?`, `$$`, `$#`, `$0`–`$9`, `$@`, `$*`, `$!`, `$-`, braced too: `${?}`, `${10}`) unquoted or double-quoted throw `NotImplementedError('shell.special-parameter')` before the line runs (was: the literal text); a quoted builtin name or a quoted prefix assignment no longer hides a missing builtin.
- `env [-i] [-u NAME] [NAME=value]… [command [args]]` runs the command with that environment (GNU env; was: printed the environment and exited 0, the command never ran); another option is `NotImplementedError('shell.env.option')`.
- `sh -c` (`binSh`) reads an unset `PATH` as dash's default, not exported; `#!/usr/bin/env <a command of this shell>` is `NotImplementedError('shell.exec.env-command')` (child_process: `child_process.spawn.shell-command`).
- `sh -c` (`binSh`) finds a command as dash does: its builtins (`echo`, `printf`, `pwd`, `true`, `false`, `cd`, `jobs`, `kill`) first; every other command of this shell or its host (`cat`, `node`, `ps` …) is a program file in each of `/bin`, `/usr/bin`, `/usr/local/bin`, found in `PATH` order beside VFS files (was: before any `PATH` entry, and with none); an absolute program path (`/bin/echo`, `/usr/bin/env`) runs that program (was 127), as does `process.execPath`. `env` and the executor search the same way.
- A `#!` line is read as Linux reads it (`parseInterpreterLine`, `@riftydev/vfs`): `\r` stays in the interpreter name (`#!/usr/bin/env node\r` exits 127, was: ran), the kernel's 256 bytes cut the line; `#!/usr/bin/env <name with spaces>` exits 127 (was a refusal); `env -S <program> <words>` runs `program words file` (node options through the shell's `node` command, else `NotImplementedError('shell.exec.node-option')`); `env NAME=v …` (endless on Linux) and other env options stay `NotImplementedError('shell.exec.env-interpreter')`. `#!/usr/bin/env node` finds node on `PATH` (was: ran without one).
- `#!/usr/bin/env -S` splits its words as GNU env (any whitespace, `\r` too; a word starting `#` ends them); env's program with a `/` runs from the cwd, never searched; a directory named like a program in a program dir is EACCES (`env`: 126 `Permission denied`), not the program; env names a program in the C locale's quoting (`'node\r'`).
- `/usr/local/bin` holds `node` alone: `ps`, `kill` and the shell's program commands are found in `/bin`, `/usr/bin` only. env's empty program name is ENOENT (127).
- Byte copies are explicit (`new Uint8Array`), never a receiver's `slice` (a Buffer's is a view, as Node's).
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- README links point at `github.com/rifty-labs/rifty`.
- Test-only: the git smart-HTTP integration bridge handles stdin write errors as a CGI server does — git chose not to read the body (a GET never does) and its stdout response stands; `EPIPE` is counted, any other error is recorded and the tests refuse it. Before, the unhandled `EPIPE` failed the whole `test:run` when git exited before the body write. A launcher seam forces that order deterministically and the test asserts every forced write hit `EPIPE`.
- Unquoted newlines separate commands; backslash-newline continues a line; word-initial `#` starts a comment; each later command expands `$VAR` after earlier ones ran (`X=1; echo $X`, bash). Operators and reserved words come from one closed table (POSIX XCU Issue 7 + bash 3.2.57, `fixtures/bash/grammar-table.json`): heredoc/here-string, fd redirects (`2>`, `2>&1`, `&>`, `<>`, `>|`), process substitution and compound commands (literal reserved words incl. `time`, unquoted `(`/`)`, `;;`) throw `NotImplementedError` (`shell.heredoc`, `shell.here-string`, `shell.fd-redirect`, `shell.process-substitution`, `shell.compound-command`); `1>`/`1>>`/`0<` are the plain redirects (no longer argv `1`/`0`); a list operator where a command must start or a redirect without a target throws bash's syntax error — all before anything runs. Frozen bash 3.2.57 fixture; `docs/public/compat/shell.md` (ADR-0091/0093 notes 2026-11-17).

- Carry file-redirection endpoint metadata into the command context (ADR-0544).

- Execute local `npx` bins through the existing resolver/Node executor; unsupported acquisition and options fail explicitly (ADR-0545).
- Unquoted word-initial `~` and `~/…` expand to `$HOME` as bash; `mv` across mounts copies then removes the source, as GNU `mv` (ADR-0531).

- Honor git status --short through the existing -s formatter; do not silently print the long summary.


- Add per-dispatch command policy and explicit background prohibition; preserve default Shell behavior.

### Fixed

- `git` command probes no longer re-collapse facade-surfaced storage failures
  into native-looking diagnostics: the amend prior-read, revision-existence
  probes, the unborn-log branch lookup, and every status/log/diff/reset/
  checkout/switch catch boundary classify absence TYPE-first (a `VfsError` is
  never absence even when its message mimics "could not find") and rethrow the
  exact failure with repository state untouched (ADR-0357).

- `ShellCommandLifecycleError`, including inside `AggregateError`, now
  preserves host process-control failure instead of inventing a command exit
  after Worker peer death (ADR-0326).

- `git status` and `git status --porcelain` preserve row multiplicity when a
  staged deletion is followed by an untracked same-path recreation, matching
  real Git's ordered `D ` plus `??` output instead of collapsing one path to a
  single misleading row (ADR-0284).
- All status-dependent Git commands now pass through one strict classifier
  preflight, so a future matrix gap throws before shell output or mutation.
- **Terminal Git handles a repository rooted at `/`.** Relative pathspecs map
  inside the repository, while `git apply` from a subdirectory still filters
  root-level patch entries out of scope.
- **Terminal Git publishes semantic replacement candidates.** Restore/checkout
  path forms name exact mapped paths; repo-wide worktree commands pair ordinary
  `.git` writes with a repo replacement candidate, and the full prepared plan is
  revalidated inside the mutation FIFO before execution.
- **Explicit empty quoted words survive into argv.** Bare `''` and `""` now
  produce one empty argument each while unquoted empty variable expansions are
  still elided and `*''` remains glob-eligible. This keeps quoted Node CLI and
  direct Shell arguments byte-for-byte faithful.
- **Terminal Git checks complete worktree plans before namespace ingress.**
  `ShellOptions.assertPortablePaths` synchronously validates absolute paths for
  checkout/switch/restore/reset/merge/cherry-pick/stash/clone/pull plus direct
  apply/revert/rm/mv writers before their first worktree, index, or HEAD write;
  the existing async mutation guard remains the sole outer FIFO.
- **Supervised abort can await physical handler settlement (ADR-0230/0256).**
  `RunOptions.awaitAbortSettlement` keeps owner teardown pending after SIGINT
  until the command handler settles; background-job disposal now does the same.
- **Cancellation cannot fork a trailing background job.** A host abort that
  settles the foreground prefix now stops before the outer `;`/`&&`/`|| ... &`
  dispatcher; the cancelled result remains SIGINT/130 instead of becoming a
  fresh job's success.
- **`cat -A` now implies `-v` like GNU (review 2026-07-06 #10).** `-A`=`-vET`
  renders non-printing bytes in GNU `^X`/`M-x` notation (`0x80`→`M-^@`,
  `0xff`→`M-^?`, DEL→`^?`); `-v`, `-e` (=`-vE`), `-t` (=`-vT`) and plain `-T`
  are accepted too. Before, `-A` silently enabled only ends+tabs and passed
  high bytes raw. Goldens verified byte-for-byte against coreutils cat
  (debian); guards: binary-transparency tests.
- **`cat` transform modes preserve binary bytes.** `cat -n/-b/-E` now splits
  on byte `0x0a` and inserts ASCII markers while preserving non-UTF-8 byte runs
  (`-v`-family modes render those bytes as GNU marks by design);
  before, those modes decoded to a JS string and re-encoded `0x80..0xff` as
  U+FFFD bytes in pipes/redirects.
- **Display decoding preserves a leading UTF-8 BOM.** Shell display strings
  (`RunResult.stdout` and live `onChunk`) now use TextDecoder's `ignoreBOM:true`,
  matching Node `Buffer.toString('utf8')` for byte streams that begin with
  `EF BB BF` while leaving the byte-transparent data plane unchanged.
- **Redirected stdout no longer streams to `onChunk`.** `cmd > file` and
  redirect-write failures still capture byte-exact stdout for the file path, but
  the terminal/display callback stays silent for stdout, matching shell
  redirect UX and avoiding binary replacement-char spew from `cat bin > out`.
- **Byte snapshot copies Buffer chunks (handoff r3).** `Writer.write` snapshots
  via `new Uint8Array(chunk)` — Node `Buffer#slice()` ALIASES memory, so the
  old `.slice()` let a command mutate its buffer after write and corrupt the
  captured/redirected bytes. Guard: binary-transparency Buffer-mutation test.
- **`cat` byte pump now has a frozen GNU coreutils fixture guard** for raw
  binary output, complementing the ADR-0198 pipe/redirect byte-transparency
  package tests.
- **Byte-transparent data plane (ADR-0198).** `Writer.write` accepts
  `string | Uint8Array`; stdout capture, pipe hand-off and `>`/`>>` redirects
  carry bytes end-to-end, and `cat` pumps raw bytes on its plain path.
  Previously every chunk round-tripped through a JS string, so
  `cat img.png > copy.png` (and any binary through a pipe) permanently minted
  U+FFFD into the payload. Display plane (`RunResult.stdout`, `onChunk`) stays
  string-typed; byte chunks decode through streaming decoders, and the decoders
  FLUSH at segment end (fix round 2026-07-05) — a trailing incomplete UTF-8
  sequence lands in `onChunk`/`RunResult.stderr` as U+FFFD instead of silently
  vanishing. PR #115 review follow-up: captured byte chunks are snapshotted
  before command-owned buffers can mutate, and string writes share the same
  streaming decoder as byte writes so live `onChunk` display matches final
  stdout/stderr ordering. Guard: `tests/binary-transparency.test.ts`.

- **A pre-aborted `run()` never starts segment 0 and resolves 130.** The
  documented contract ("resolves immediately when already aborted") was
  violated: the segment loop checked the abort AFTER `runSegment`, so a run
  cancelled before dispatch still executed its first pipeline segment (side
  effects started) and resolved with that segment's exit code. The loop now
  pre-checks per segment; a run whose segments were all cancelled resolves 130
  (a shell's kill-before-start), empty-tail no-op lines keep exit 0. A trailing
  BACKGROUND job (`cmd &`) is covered too — `run()` refuses a pre-aborted line
  before the job forks. Guards: `shell.test.ts` pre-aborted cases (foreground +
  background).

### Added

- **One live command resolver across execution and discovery (ADR-0362).**
  Registered commands, explicit regular VFS files, and nearest ancestor
  `node_modules/.bin` launchers now drive `run`, `which`, `hasCommand`,
  `commandNames`, typo suggestions, and the new `Shell.complete`, including
  active argv-0 after operators/env prefixes. Direct misses, directories, and
  non-directory path components retain distinct 127/126 diagnostics; resolved
  entries reach `BinExecutor` as normalized absolute paths, while `help` remains
  a registered-command synopsis.
- **Instance-local filesystem (ADR-0280).** `ShellOptions.fileSystem` binds
  builtins, redirects, globs, recursive walkers, `.bin` lookup, and Git's
  derived async view to one `FsSync`; omitted callers keep the dynamically
  resolved ambient sync/async VFS behavior.
- **Host-owned VFS mutation guard (ADR-0276).** `ShellOptions.mutationGuard`
  batches each logical `rm`/`mv`/`cp`/`mkdir`/`touch`, stdout redirect, and git
  mutation through the shared `@riftydev/vfs` intent contract before bytes
  change. Git publishes exact worktree paths where known, root-wide intents for
  branch/tree operations, and narrow `.git`/config intents for metadata writers
  so repositories nested under `node_modules` cannot bypass package trust;
  read-only porcelain stays unguarded. Background Shell clones retain the same
  guard. Guarded Git plans pin their governing repository root and abort before
  mutation if it changes while queued. Guards: `mutation-guard.test.ts`.
- **Exact process exits survive shell composition (ADR-0257).** Process-backed
  commands may return discriminated `{code, signal}`; `Shell.run()` retains it
  beside `exitCode` through `&&`/`||`/`;`, pipelines, nested npm hooks, and owned
  abort settlement. Invalid rich pairs and numeric statuses fail loudly.
- **Run-scoped terminal dimensions (ADR-0225).** `RunOptions` and
  `CommandContext` carry `TerminalResizeSource`; TTY contexts read live
  `cols`/`rows`, while redirects and non-final pipe stages remain non-TTY and
  receive no resize source.
- **Shell input redirect `cmd < file`.** A `< file` operand (anywhere in a simple command, rightmost wins — mirrors the `>`/`>>` scan) reads the VFS file as the command's stdin via the same one-shot reader the pipe hand-off uses; an explicit `< file` overrides any inherited pipe stdin. A missing/unreadable file → `cmd: file: No such file or directory` exit 1 and the command does not run. Composes with pipes (`grep x < f | wc -l`). Background `cmd < file &` stays a loud ceiling. Guards: `input-redirect.test.ts`.
- **Shell pipes `a | b`.** The dispatcher now splits a segment on `|` and runs the stages left→right, BUFFERING each stage's stdout into the next stage's `ctx.stdin` (a one-shot reader). Only the final stage streams stdout to the terminal; every stage's stderr passes through (bash never pipes stderr); pipeline exit = the last stage's exit (POSIX). To make chains work, `cat`/`grep`/`wc`/`head`/`tail` now drain `ctx.stdin` when given no FILE operand (a `-` operand also reads stdin, GNU) — so `cat f | grep x | wc -l`, `ls | wc -l` work. A piped BACKGROUND job (`a | b &`) stays a loud ceiling. `>`/`>>` redirect composes per-stage. Guards: `pipes.test.ts`.
- **`help` builtin.** `help` lists the live registered command registry (sorted;
  includes host-registered `node`/`npm`/`vite`) plus a note that those run
  programs; `help <cmd>` prints a one-line synopsis, unknown topic →
  `help: no help topic for '<cmd>'` exit 1. It intentionally excludes installed
  `.bin` discovery names. Guards: `help.test.ts`.
### Changed

- `git commit`'s empty/no-op refusal classifier now comes from `@riftydev/git`
  (`commitRefusal` / `EMPTY_COMMIT_MESSAGE_ERROR`) instead of a private copy, so
  shell and playground SCM refuse identically (ADR-0184). No behavior change —
  `git-cli.test.ts` golden wording unchanged.

### Fixed

- **No more confidently-wrong `Run <builtin>` for known external tools.** A denylist (`npx`, `yarn`, `pnpm`, `bun`, `sed`, `awk`, `cut`, `tree`, `code`, `vim`, `nano`, `python`, `cls`, `curl`, `wget`) suppresses the fuzzy `Did you mean …?` suggestion that would map e.g. `npx`→`npm`, `cut`→`cat`, `tree`→`true` into a clickable Run of an unrelated command. Recognized package managers (`npx`/`yarn`/`pnpm`/`bun`) instead get a directed `<tool>: not available — rifty wires npm (try: npm install …)` (exit 127). Genuine typos of real builtins within the existing edit-distance threshold still suggest. Guards: `shell.test.ts`, `terminal-quick-fix.test.ts`.
- **Command substitution `$(…)` / backticks no longer pass through as a silent literal (Fidelity).** The tokenizer now throws a directed `NotImplementedError('shell.command-substitution')` when `$(…)`, `` `…` `` or `$((…))` arithmetic appears in an UNQUOTED or DOUBLE-QUOTED context (where bash would substitute) — previously `echo $(date)` silently printed the literal `$(date)`. Single-quoted forms stay literal (bash-faithful). Surfaces as a clean shell diagnostic via the existing `run()` rejection path. Guards: `shell.test.ts`.
- **PR #78 review fixes for git porcelain fidelity.** Ambiguous revision/path operands now refuse with real git's `both revision and filename` fatal (including untracked worktree filenames and later `log`/`diff` operands); annotated-tag checkout/reset paths no longer corrupt HEAD via tag/tree objects; `git apply` context failures exit 1 with `patch failed` text while capability ceilings stay `NotImplementedError`; `stash push` no longer persists fallback identity into `.git/config`; merge-commit `show` renders `Merge:` and suppresses the default patch; bare `ls-remote` defaults to `origin`; `clone` with no URL exits 129 with usage; and success output now covers `reset --mixed`, `tag -d`, `git rm`, and clean `cherry-pick`. Guards: `git-cli.test.ts`.
- **`git` fidelity hardening — no silent false-successes, faithful error surfaces (ADR-0167).**
  - **Repository guard.** Every verb except `init`/`clone` now verifies a repo governs the cwd first (real git's discovery, walking up for `.git`). A NON-repo → `fatal: not a git repository (or any of the parent directories): .git` (exit 128) instead of a silent false-success (`status` had reported a clean tree, `commit` fabricated a root commit).
  - **`commit` no longer fabricates an empty commit.** Nothing staged → real git's exit-1 summary to stdout (`nothing to commit, working tree clean` / `… untracked files present` / `nothing to commit (create/copy files…)`), no commit written; `--amend` still allowed.
  - **`commit -a`/`--all` + `-am`** stage tracked modifications + deletions (not untracked) before committing (`git add -u` semantics); combined short clusters expand correctly. Any UNKNOWN `commit` flag now loud-throws (`git.commit.<flag>`, exit 128) instead of being silently ignored.
  - **`diff`** is the unstaged delta (index ↔ workdir, like bare `git diff`); untracked + ignored files are no longer shown.
  - **Core-verb error fidelity.** `log` on an unborn HEAD → `fatal: your current branch '<b>' does not have any commits yet` (128); `add` of a missing path → `fatal: pathspec '<x>' did not match any files` (128) — no leaked iso-git "Could not find …" exit-1.
  - **`clone <url> [<dir>]`** clones into a NEW subdirectory (url basename, or the explicit `<dir>`), not the cwd; a non-empty destination is refused with git's `fatal: destination path '<x>' already exists and is not an empty directory.` (128).
  - **`switch <name>`** that is neither a branch nor any ref → `fatal: invalid reference: <name>` (128), not a leaked plumbing error.
- **`git` fidelity hardening, round 2 (adversarial audit follow-ups).**
  - **Repository guard validates `.git/HEAD`**, not just a `.git` entry — a bare `mkdir .git` / empty / partial `.git` (or a `.git` FILE) is no longer accepted as a repo (was a silent false-success: `status` reported clean). Discovery keeps walking up, ending in the `not a git repository` fatal.
  - **`commit -m a -m b`** joins paragraphs (`a\n\nb`) instead of silently dropping the first; **`commit -m ''`** → git's `Aborting commit due to empty commit message.` (exit 1), not a leaked iso-git `MissingParameterError`. The one-line summary shows only the message's first line.
  - **`git add` flag discipline + all-or-nothing.** Unknown flags loud-throw `git.add.<flag>` (was silently dropped); recognizes `-A`/`--all`/`-u`/`--update`/`-f`/`--force`. Pathspecs are validated before staging (a single miss stages nothing); a gone-but-tracked path stages its deletion; an explicit ignored path is refused unless `-f`; no pathspec → git's `Nothing specified, nothing added.` advisory (exit 0, was a spurious exit 1).
  - **`git diff` never silently returns the wrong tree.** The hardening first made non-bare forms loud; the hard-ceil pass now implements `--cached`/`--staged`/`HEAD`/two-ref forms with the correct tree selection. Binary changes render `Binary files … differ`.
  - **Adversarial git hard-ceil audit fixes.** `git diff HEAD <path>` and `git diff --cached [<rev>] <path>` parse pathspecs without requiring `--`; `git log -- <path>` filters history; `git show <commit>` prints the patch; `git reset --hard <rev>` deletes tracked files absent from the target tree; `git stash pop/apply/drop stash@{n}` selects the requested entry while `stash -u` loud-throws the tracked-only stash ceiling; `git ls-remote origin` resolves configured remotes; `git rm` refuses modified tracked files unless forced; `git mv` refuses destination overwrite unless forced.
  - **Review hard-ceil fix-pass.** `remote`/`checkout -b`/`switch -c`/`merge`/`cherry-pick`/network verbs no longer ignore extra operands; unsupported merge/cherry-pick flags are loud ceilings. `git rm` separates `-r` from `-f`, validates every pathspec before mutation, and refuses directory recursion without `-r`. `git mv` proves the source is tracked before VFS writes and supports moving files into an existing directory. `reset HEAD -- <path>` parses correctly, while mode+pathspec forms loud-throw. `stash push <pathspec>` and missing `-m` values loud-throw before mutation. `clone`/`fetch` parse `--depth` and `--single-branch`; `log -n 0` prints nothing and unsupported `--format` tokens loud-throw.
  - **Usability phase 1.** Git commands now work from repo subdirectories by translating cwd-relative pathspecs to repo-root paths for add/diff/log/checkout/restore/reset/rm/mv. `diff` adds `--name-only`, `--name-status`, and `--stat`; patch output includes `---`/`+++` file headers. Network porcelain accepts single `src:dst` refspecs, `fetch --tags/--prune/--prune-tags`, `push --tags`, `ls-remote --tags/--heads`, and `clone --no-tags`; multi/wildcard refspecs remain loud ceilings.
  - **Clean patch/revert workflows.** `git revert <commit>` now handles the clean single-parent case all-or-nothing: clean worktree, touched paths still matching the reverted commit's post-image, inverse worktree/index update, and a normal `Revert "<subject>"` commit. `git apply <patch-file>` / `git apply -` now applies clean text unified diffs to the worktree (not index) with add/modify/delete support and preflighted all-or-nothing conflict detection. Unsupported conflict/sequencer/3-way/index/binary/rename/mode/mailbox forms throw directed `git.revert.*` / `git.apply.*` ceilings before mutation.
  - **`git fetch`/`pull`/`push` with a remote NAME** (`git push origin main`) resolve the remote from config instead of mistaking it for a URL transport ceiling; `-f`/`--force` honored on push; other network flags loud-throw.
  - **`git clone`**: the destination-exists guard runs before transport (so ssh + non-empty dest reports the dest fatal, not the transport ceiling); no `<url>` → git's `fatal: You must specify a repository to clone.`; a `…/.git` URL falls back to the host so the destination is never empty.
  - **Defensive error mapping** for `status`/`branch`: a corrupt-repo iso-git `NotFoundError` maps to `fatal:` exit 128 rather than leaking as the shell's generic exit 1.
  - **Review fix-pass hardening.** Cwd-relative pathspecs that resolve outside the repo now fail before reaching plumbing (no leaked isomorphic-git `RangeError` and no misleading ignored-file refusal). `git apply` now parses hunk body lines that begin with `---` as removals, and `git apply - extra.patch` loud-throws `git.apply.multiple-files` instead of silently ignoring the extra patch operand. Guards: `git-cli.test.ts`.
  - **Post-review silent-success fixes.** `git add` pathspec staging now honors `-f`, `-u <pathspec>`, directory deletions, and `-A <pathspec>` without staging unrelated paths. `git tag -m` creates annotated tags; annotated-tag editor workflows and extra operands loud-throw before mutation. `git log <path>` works without `--`; reflog revspecs in `reset` render as exit-128 ceilings; `git apply` from a subdirectory ignores patch entries outside that cwd scope; `push --tags` checks the remote transport even when no local tags exist. Guards: `git-cli.test.ts`.
  - **Hard-ceil completion pass.** `git add -f .` / `git add -f <dir>` now stages ignored children even when ordinary tracked changes also match the pathspec; `HEAD^0` resolves as the current commit across diff/log/show/reset while invalid parent revspecs no longer degrade into empty pathspec diffs or escape explicit tree-ish forms; implicit `diff`/`log` pathspecs that match no worktree/index path are fatal unless `--` is used; `checkout <bad-source> --` validates the source; `reset HEAD^0 -- <path>` unstages like `HEAD`; `git log --max-count=<non-integer>` is fatal; `git config <key> <value> <value-pattern>` and `git config --get <key> <value-pattern>` loud-throw `git.config.value-pattern` before mutation; `git apply` from a subdirectory ignores unsupported metadata for outside-cwd entries before parsing, while in-scope rename/copy/no-newline metadata maps to directed `git.apply.*` ceilings. Guards: `git-cli.test.ts`.

### Added

- **`git` porcelain expanded to the current browser/VFS hard ceiling.** The shell
  now wires `reset` (path/soft/mixed/hard), parent revspecs (`HEAD~n`, `^`) for
  checkout/restore/diff/log/show, `diff --staged`/`--cached`/`HEAD`/two-ref,
  `show`, `tag`, `remote`/`ls-remote`, clean fast-forward `merge`, clean
  `cherry-pick`, tracked-file `stash` push/list/pop/apply/drop with `stash@{n}`,
  and index-aware `git rm` / `git mv`. Unsupported flags/workflows still exit 128 through directed
  `NotImplementedError`s; no subcommand silently falls back to a different tree.
- **`git` builtin over `@riftydev/git` (isomorphic-git on the ambient VFS).**
  Local porcelain: `init`, `status` (`--porcelain` v1 `XY` + human default),
  `add <pathspec…>` (incl. `.` / `-A`), `commit -m`, `log` (+ `--oneline`),
  `diff` (structured unified-diff text), `branch`. Identity/dates derive from
  `GIT_AUTHOR_*` / `GIT_COMMITTER_*` env (fallback `rifty`/`rifty@localhost`).
  Porcelain `XY` mapping cross-checked against real git 2.50.1. Network verbs
  (`clone <url>`/`fetch`/`pull`/`push`) drive smart-HTTP via the facade; any
  failure — unsupported-transport / cross-origin `NotImplementedError`, or a real
  network/protocol error — surfaces as exit 128 with its message on stderr
  (`pull` commits the merge under the shell-env identity; `clone` without a
  `<url>` → exit 128). Unknown subcommand → exit
  1; no ambient filesystem → exit 128. Conformance-locked: `git-fixtures.test.ts`
  byte-asserts `status --porcelain` (untracked / staged / mixed) + `log
  --oneline` against frozen real-git 2.50.1 golden fixtures
  (`packages/git/fixtures/`, ADR-0093) — never spawns git at test time.
- **`git checkout` — branch-switch + file-restore, byte-exact to real git
  2.50.1.** `checkout <branch>` (switch / already-on), `-b <name> [<start>]`
  (create+switch), `-f`/`--force`, `<full-sha>` (detached HEAD + advisory),
  `-- <pathspec…>` and `<tree-ish> -- <pathspec…>` (restore from index / tree),
  bare-positional ref↔path disambiguation (single arg: ref wins — branch
  precedence, matching real git; neither → pathspec-miss). Bare `git checkout`
  (and `git checkout --` with no pathspecs) is a clean-tree no-op (exit 0,
  silent). EVERY message goes to stderr (stdout stays empty); restore is
  silent. Typed git user-errors map to git's exact stderr: conflict refusal +
  pathspec-miss (exit 1), branch-exists (exit 128). Ceiling
  flags/args (`-B`, `--orphan`, `-p`, `-m`, `--ours`/`--theirs`, `-t`, bare `-`,
  reflog revspecs (`@{-1}`/`HEAD@{1}` → `git.checkout.revspec`),
  any unrecognized flag) and glob/magic pathspecs throw
  `NotImplementedError('git.checkout.<x>')` exit 128 — loud, never silent.
  Conformance-locked: `git-fixtures.test.ts` byte-asserts switch/create/already/
  conflict/detached/restore (both streams) against frozen real-git fixtures
  (`packages/git/fixtures/checkout-*`); the detached test pins the canonical SHA
  `7fdebb4…`.
- **`git switch` / `restore` / `config` + `commit --amend` + identity from
  config.** `switch <branch>` / `-c [<start>]` / `--detach <commit>` (branch-only,
  reuses the checkout engine; byte-exact stderr vs git 2.50.1 — `switch --detach`
  prints the HEAD-line ONLY, no advisory block; a non-`--detach` commit →
  `fatal: a branch is expected, got commit` exit 128; `switch -` →
  `NotImplementedError('git.switch.previous')`). `restore [--staged]
  [--source=<tree>] <pathspec…>` (worktree from index/tree, or `--staged`
  unstage via `resetIndex`; silent like git; `--staged --source` →
  `git.restore.staged-source`; parent revspec source (`HEAD~1`, `main^`) is
  supported; no-match → pathspec-miss exit 1). `config <key>` / `config <key>
  <value>` (bounded get/set on `.git/config`; unset key → exit 1 silent;
  `--list`/other flags → `git.config.<flag>` exit 128). `commit --amend`
  replaces HEAD (reuses the prior message when no `-m`). Author identity now
  resolves `GIT_AUTHOR_*` env → `user.name`/`user.email` config → built-in
  default, so `git config user.email x` then `git commit` (no env) authors as x.
  Conformance-locked: `git-fixtures.test.ts` byte-asserts switch
  (existing/create/already/detached) + restore (worktree/staged) against frozen
  real-git 2.50.1 fixtures (`packages/git/fixtures/{switch,restore}-*`).
- **Installed CLIs invokable by name — PATH-style `node_modules/.bin` lookup
  (ADR-0137).** A command miss now walks up to the nearest
  `node_modules/.bin/<name>` launcher shim (resolution order: registered
  builtins/commands → walk-up → miss) and runs it through an injected
  `BinExecutor` (`ShellOptions.execBin`). Bare names only — a name containing
  `/` is a path, never a PATH lookup. A shim found with no executor wired ⇒
  exit 126 ("installed, cannot execute here"), distinct from the 127 miss —
  never a silent stub. `which <cli>` now reports the resolved shim path; a
  builtin still shadows a same-named shim. New public API: the `BinExecutor`
  type. Closes the historical shell `.bin` execution backlog.

### Fixed

- **`git` restore/config/amend ceilings now throw LOUD at exit 128, never leak as
  a generic exit-1.** `git restore` with no pathspec renders via the restore error
  renderer (`git.restore.no-pathspec`, exit 128) instead of escaping uncaught to
  the shell handler. `git config` flag/no-key ceilings use the typed
  `NotImplementedError('git.config.<flag>')` (message-format parity with the
  compat matrix; `--list` etc. stay byte-identical at exit 128). `commit --amend`
  on an unborn HEAD (fresh repo, no commit) now prints `fatal: You have nothing
  to amend.` exit 128, not the leaked iso-git `Could not find HEAD` exit-1.

- **Trailing `&` after a compound separator now backgrounds only the final
  segment.** `echo a ; slow &` runs `echo a` in the foreground and starts only
  `slow` as a background job; `&&`/`||` short-circuit semantics are preserved.

- **Review pass 2026-06-07** (see `docs/backlog/review-2026-06-07.md`):
  - **`rm -rf $UNSET` no longer wipes the cwd.** An unquoted word that expands to
    nothing (`$UNSET`) is now elided (bash word-splitting) in `expandArgs`, so it
    can't collapse to an empty path that resolves to cwd. A quoted `''` still survives.
  - **`>>` append of non-ASCII no longer drops data.** The append buffer was sized
    by `stdout.length` (UTF-16 code units) but filled with UTF-8 bytes → `RangeError`
    → `[EREDIRECT]`. Now sized by encoded byte length.
  - **Redirect:** truncates/creates the target even when the command writes nothing
    (`grep nomatch x > f` empties `f`); extracts a `>`/`>>` from anywhere in the
    command (not just the final two tokens — `echo hi > f extra` no longer leaks
    `>` as a literal arg); allows a target that starts with `-`.
  - **Trailing `;` no longer resets the exit code to 0** (`false ;` ⇒ 1) — empty
    segments are skipped.
  - **Command-thrown errors render as `cmd: message`, not a JS stack trace.**
  - **`rm`/`mkdir`/`touch` flag parsing rewritten** to the shared convention
    (bundled short flags, `--`, **loud `NotImplementedError` on unknown flags**):
    `rm -fr`/bundles now work; `mkdir -pv`/`touch -c` no longer create a file/dir
    literally named after the flag; `rm DIR` without `-r` is refused; missing-operand
    handled; GNU `strerror` messages.
  - **`mv SRC EXISTINGDIR`** lands at `DIR/basename` (GNU — file AND dir sources;
    was EISDIR for files / direct-rename-ENOTEMPTY for dirs). ENOTEMPTY now surfaces
    only on a real overwrite (`DIR/basename` already a non-empty dir). `mv` errors
    now use the shared GNU `strerror` wording (`cannot stat`/`cannot move`).
  - **`grep -r`** prints matched paths as-given (relative to the start path, like
    `find`) instead of absolutized — e.g. `grep -r x .` → `./a.txt`, not `/abs/a.txt`.
  - **`ls -l ABSOLUTE_FILE`** from a non-root cwd no longer crashes (resolve, not raw
    join); **`ls` column widths** now ignore SGR colour bytes (alignment under
    `--color`).
  - **`head` with no FILE** returns a clean exit 1 (matching cat/tail/wc) instead of
    throwing.

### Refactor

- `strerror` (errno→GNU text) and `escapeRegExp` consolidated into `_shared.ts`;
  `cat`/`cp`/`wc`/`grep`/`mkdir`/`rm`/`touch` + `_glob` now import them (was copy-pasted).

### Added

- **Command-not-found suggestions (ADR-0104).** Unknown commands still exit 127,
  but close typos now print one conservative `Did you mean 'cmd'?` diagnostic
  from the current command registry, including custom `registerCommand`
  commands. Distant names stay quiet.
- **Command-name completion seam (ADR-0104).** `Shell.commandNames()` returns a
  sorted list of builtin + registered command names so hosts can complete argv-0
  without reaching into the private command registry.
- **Shell env snapshot seam (ADR-0116).** `Shell.envSnapshot()` returns a
  defensive copy of the mutable shell env so hosts can persist terminal state
  without exposing the internal env object.
- **Inline image producer (ADR-0105).** New `img` builtin emits a tiny iTerm
  inline-image PNG sequence on TTY output and writes nothing on non-TTY output.
- **Core command allowlist (ADR-0120).** `coreCommandNames()` exposes builtin
  coreutils only, excluding host-registered commands such as `npm`; playground AI
  command suggestions use it as their safety boundary.
- **Background jobs (ADR-0121).** Trailing `cmd &` starts a shell-level
  background job in a cloned shell, returns the prompt immediately, streams
  output through `onChunk`, and records status in the new `jobs` builtin.
  Non-trailing/nested `&`, pipes, and input redirect stay loud unsupported paths.
- **Foreground stdin and mouse demo (ADR-0122).** `RunOptions.stdin` now flows
  to `ctx.stdin`, and the new `mouse-demo` builtin enables DECSET 1000/1006,
  reads one raw input chunk, then prints escaped bytes for browser e2e coverage.
- **OSC 8 grep file links (ADR-0105).** In interactive TTY output, `grep`
  filename prefixes are wrapped in OSC 8 `file://` links to their resolved VFS
  path while preserving the GNU/as-given label. Non-TTY output stays byte-stable.
- **Rich terminal builtins:** rich `ls` (column layout via `_columns`, `-l`/`-a`/`-1`,
  `--color=auto/always/never` SGR via `_sgr`), `grep -r/-n/-i/-v/-c` (tri-state
  exit 0/1/2), `find` (path/`-name`/`-type` over `_walk`), `which NAME...`
  (presence probe injected from the shell — no reverse import), `clear`, `sleep`.
  Glob expansion of unquoted args wired in the dispatcher (`_glob`). New shared
  helpers under `src/commands/`: `_walk` (recursive VFS tree walk), `_sgr` (SGR
  color codes), `_columns` (terminal column packing), `_glob` (segment matcher).
  Legacy inline builtins (`pwd`/`cd`/`mkdir`/`rm`/`env`/`touch`) relocated to
  their own `commands/<cmd>.ts` files; `builtinCommands` now takes a `hasCommand`
  probe (second param) to wire `which`.
- **ADR-0088 (file-arg coreutils):** new pure-JS builtins over `syncMirror()`, one
  file each under `src/commands/` + a `_shared.ts` (`resolve`/`enc`/`dec`):
  `cat -n/-b/-A/-E`, `head -n/-c` (incl. negative-N), `tail -n/-c` (incl. `+N`;
  `-f` throws), `wc -l/-w/-c/-m`, `cp [-r] [-n]` (over `copyFileSync`/`cpSync`),
  `mv [-n]` (over `renameSync`, mtime-preserving), `basename`/`dirname`/`realpath`
  (path-math; realpath is normalize+exists, no symlinks per ADR-0050), `seq -s/-w`,
  `true`/`false`, `printf` (`%s %d %x %o %c %%` + escapes, arg-recycling), and an
  upgraded `echo -n/-e/-E`. Every unimplemented flag throws
  `NotImplementedError('shell.<cmd>.<flag>')` (no silent stub); each defines its
  GNU-faithful exit code (load-bearing for `&&`/`||`). Registered in
  `builtinCommands`. **Follow-up:** ADR-0093 node-fs-reuse parity cases for the
  tier-c builtins (cat/head/tail/wc/basename/dirname/realpath/cp/mv) and the
  compat-matrix rows are tracked for the milestone-DoD closer (A-033); ls/grep/find
  (frozen-GNU-fixture tier) land with the SGR/columns/walker helpers in a later phase.

- **ADR-0091:** `tokenize` now returns `Token[]` (was `string[]`) — a word token
  `{ value, quoted }` carrying quote provenance, or an operator token `{ op }`.
  `quoted` is `true` iff ≥1 character of the word came from inside `'…'`/`"…"`,
  the load-bearing bit that lets the dispatcher keep `grep '*.ts'` literal while
  expanding `grep *.ts` (glob expansion lands in a follow-up). New exports:
  `Token` type + `isOp` guard. `shell.ts` consumes `Token[]` throughout
  (splitOnJoiners, env-prefix pop, redirect extraction, bare-`&` rejection via
  the `op` discriminator — not a substring match). **Public-API break** to
  `tokenize`'s return type; contained to `@riftydev/shell` (no external
  importers). Pure type-shape change — observable parse behavior is unchanged
  (the existing assertions are preserved via a `vals()` projection; the new
  `quoted` bit gets its own `tokenize-provenance.test.ts`).

- **ADR-0089:** `CommandContext` gains four optional fields — `stdin?: StdinReader`
  (async `read(): Promise<Uint8Array | null>`, `null` = EOF), `isTTY?: boolean`,
  `cols?`/`rows?: number`, and `signal?: AbortSignal` — plus a new exported
  `StdinReader` type. All optional, so every existing builtin and
  `registerCommand` registrant (incl. `npm-shell-command`) compiles and behaves
  unchanged. `RunOptions` gains optional `signal`/`isTTY`/`cols`/`rows`.
  `Shell.run` now owns a per-run `AbortController`: the host `signal` forwards
  into it, each command observes `ctx.signal`, and a SIGINT **resolves** `run`
  with exit `130` even when a handler never returns on its own (a `vite`/`node
  http` dev server) — via `Promise.race`, cooperative (not a hard kill), with
  the listener removed on settle (no leak). The redirect path (and future pipe
  RHS) forces `ctx.isTTY` false so `--color=auto` emits no SGR into a
  file/stream. **Relationship to Q-2026-06-05-317:** this foreground-dispatcher
  cancellation contract is COMPLEMENTARY to and NOT subsumed by the kernel
  worker-teardown question — cooperative shell-side abort vs kernel realm
  teardown are separate decisions, kept decoupled.
- `Shell.run(line, options?)` now accepts an optional `onChunk(chunk, stream)`
  callback that fires synchronously for every stdout/stderr write a command
  produces. Lets the terminal show `npm install` progress bars and
  `vite dev` request logs in real time instead of receiving the full blob
  after `await`. `RunResult.stdout` / `RunResult.stderr` still carry the
  captured payload — the option is additive.
- `&&` / `||` / `;` compound-chain parsing: `cd app && npm install` now
  runs both segments with POSIX joiner semantics (`&&` only on success,
  `||` only on failure, `;` always). Quoted joiners stay literal
  (`echo 'a && b'` is one argument). Tokenizer emits the new joiners as
  their own tokens.
- Initial package (M10): tokenizer, `Shell` dispatcher with built-ins
  (`pwd`, `cd`, `ls`, `cat`, `echo`, `mkdir`, `rm`, `env`, `touch`),
  `>` / `>>` redirection, env-assignment prefix, `registerCommand` for
  external commands. 13 unit tests.
- Tokenizer: POSIX-style quote semantics — single quotes are literal, double
  quotes expand `$VAR` / `${VAR}` and honour `\$` / `\"` / `\\` / `` \` ``
  escapes. Unquoted `$VAR` also expands. Unknown variables expand to the
  empty string (POSIX). Unsupported expansion forms (`${VAR:-default}` etc.)
  throw rather than silently dropping characters.
- `touch` on an existing file now bumps its mtime through `FsSync.utimes`
  (ADR-0029); works on every backend, including OPFS. Dropped the
  `@riftydev/vfs/internal` backend-sniffing import and the
  `NotImplementedError('shell.touch.utimes')` escape hatch.

### Changed

- `Shell.run` passes the shell env to the tokenizer so `$VAR` expansion
  works in command arguments.

### Loud `NotImplementedError`s (replaced silent drops)

- Bare `&` (background execution) now throws
  `NotImplementedError('shell.background')` instead of silently merging into
  the previous argument. Use foreground execution.

(legacy entries — preserved for context)

- `<` input redirect now throws `NotImplementedError('shell.input-redirect')`
  with the M12 work-item hint, instead of being silently dropped by the
  dispatch step.
- `|` (pipe) operator now tokenises as its own `'|'` token (previously it
  could get buried inside an argument, e.g. `cat f | grep x` silently
  losing the pipe). The dispatcher throws
  `NotImplementedError('shell.pipe')` when a pipe token is encountered,
  matching the `<` pattern.

### Fixed

- Redirect write failures (`> path`, `>> path`) no longer silently dump the
  buffered output onto stdout. When the underlying `writeFileSync` throws,
  the shell now: clears stdout (the data was intended for a file, not the
  console), populates stderr with a `redirect write failed: <path>: <msg>
  [EREDIRECT]` line, and returns a non-zero exit code so callers can detect
  the failure unambiguously.

### Internal

- Removed an unused public `CommandContext` / `ShellCommand` type re-export
  from `builtins.ts`. The single canonical source of these types is
  `./types.ts`; the public package surface (`./index.ts`) already exports
  them from there.

### Dependencies

- Added `@riftydev/io` (workspace) for `NotImplementedError`.
