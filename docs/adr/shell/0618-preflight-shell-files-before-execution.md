# ADR 0618: Preflight shell files before execution

Status: Proposed
Date: 2026-12

## Decision

Own a POSIX syntax tree and async executor in `@riftydev/shell`. Compare with live
Linux dash. Parse a whole input, including substitutions and inactive branches,
before its first effect. Check a dynamically selected script when selected.
Name the first refusal encountered in source order. Precedence among multiple refusals is unspecified.
Keep quote provenance, defer expansion and preserve redirect order. No launcher
text matching. Preflight at `startFile` when the interpreter resolves to sh. One sh entry
(`sh` argv, options parsed once) serves `startFile`, `sh file` and `sh -c`. In the COI Workbench
a node-entry Worker runs the file; a top-level `exec node file` continues that Worker as the
program (same pid, ppid, stdio), as `execve`. No kernel protocol change. Local `npx` keeps its
route for now.

The script starts no child, so its stdin stays the process's (2026-12). Admitted = generated: one
table per command (`script-commands.ts` `COMMANDS`: forms × operand alphabets) and per construct
(preflight); the check runs on a command's exact words — in preflight when all are literal, else when
reached — and the generator (`script-exec-dash.test.ts`) sorts its draws through the same checks.
Property: (a) syntax outside the cut, a dash builtin not carried, a construct outside its table and a
literal form outside a command's table → preflight, nothing runs; (b) a command's words are expanded
first, as sh does; then a program other than the `exec` operand, or words outside the command's
table, → named refusal, the command unstarted, non-zero status, earlier effects stand (launchers
name `cygpath` in a dead branch, so not preflight); (c) an `exec` target is judged at the `exec`
through one physical resolver on the VFS (`program-dirs.ts` `reach`, what `execve`/`open` do: links
followed, `..` after a link physical, no lexical fallback), shared by `sh file`, `command -v`, `test`,
the child lookup, the typed line, `env` and `#!/usr/bin/env` (candidates `spellings`: the name with
`/`, else `entry/name` per `PATH` entry): dash's 127/126, node or a sh file takes the process, another
program or a builtin name found as one → refused; the target is resolved once and travels as a pair:
the physical file or machine program that runs (no lookup again) and the pathname as written. Its
argv is built once, in `startFile`, as the kernel builds it for a `#!` file:
interpreter, its words, the pathname as written, the caller's arguments — `$0`/`$1` of a sh
interpreter, an env chain's file place; node gets its argv as written in its physical cwd (getcwd),
and node's own parse (runtime-js) finds its script and makes `argv[1]` of it, as Node. Each started
program's name or spelling is searched once (`reach` of it, of each `PATH` candidate, of a
`/bin/<name>`); what a host program found reaches runtime-js as found (`ChildCommandIo.spawn`'s
`found`), never searched again; exempt: the `exec` Worker re-walks the admitted physical path to open
it (Decision 172, row `tests/integration/shell-started-once.test.ts`). Known differences from dash
inside the tables are a declared ceiling: pinned rows (dash's reading next to rifty's), compat ⚠️,
`backlog/shell/sh-executor-dash-differences`. Outside the tables (2b):
echo `\`, sed past a literal single-byte `s`, numeric `test` past short decimals, `command -v`
past a plain name (`exit` takes every operand since PR t3/sh-line-exit: dash's `number()`, `exit-status.ts`), case patterns past literal ASCII `*`/`?`, `${00}`-style
names, assignments with redirects, globs across word parts; programs before `exec`, a shared fd 0.

## Evidence

Node 24.16.0, dash 0.5.12. A disposable JS tree walker using native utilities
and [just-bash](https://github.com/vercel-labs/just-bash) 3.6.5 with native command
adapters each matched ten launcher and package cases, including pnpm 11.5.2,
npm 11.21.3 and Vite 7.3.8 build hashes. The tree walker matched 22/24 overall
(two deliberate refusals). just-bash matched 21/24. It expanded braces and ran
past `exec` twice, turning status 23 into 0 in one case.

The Apache-2.0 browser entry alone measured 1,314,287 bytes (371,596 gzip).
Its command API passes whole stdin and returns output plus numeric status.
In a separate Node pipeline, the writer waited for a file the reader created on
first data. Only dash and the prototype delivered data before the writer exited.
BusyBox excluded by ADR-0088. Process replacement in a Worker matched Linux: pid, ppid,
argv (space, empty), stdin bytes, split stdio, handled SIGUSR2 code 23; a handled SIGTERM ends
`(null, SIGTERM)` on both the node and sh routes (existing PID/PPID-tree ceiling).

## Migration

Keep ADR-0595's working line path until the new executor covers its behavior.
Prove unchanged launchers in COI Workbench first, then no-COI. Preserve PID,
signals and descriptors on `exec`. Isolate cwd and variables per pipeline stage
and substitution. Cover concurrent byte pipes, cancellation, status and `set -e`.
Delete the old child line path once both hosts pass existing line cases and
dash parity for files, `sh -c` and `npm run` on one executor. Interactive lines
retain their Bash behavior and public `tokenize` contract.

## Decisions

- 2026-12-23 — typed lines, no-COI commands, `sh -c` and npm lines run on this tree and `Runner` with a dialect (`bash` for a typed line, `sh` for the rest); the flat line path and public `tokenize` are deleted. Whole-line refusal before any effect stays. Pipelines still run stage by stage.
