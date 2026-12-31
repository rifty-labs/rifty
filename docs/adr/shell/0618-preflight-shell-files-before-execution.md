# ADR 0618: Preflight shell files before execution

Status: Proposed
Date: 2026-12

## Decision

Own a POSIX syntax tree and async executor in `@riftydev/shell`. Compare with live
Linux dash. Parse a whole input, including substitutions and inactive branches,
before its first effect. Check a dynamically selected script when selected.
Name the first refusal encountered in source order. Precedence among multiple refusals is unspecified.
Keep quote provenance, defer expansion and preserve redirect order. No launcher
text matching. The sh that runs a file parses the whole of it before it runs any; exec lookup
(`startFile`) finds the file and starts sh, as the kernel does, and does not read its text as sh: the
parser loads with `Shell`, no part of every program's start. One sh entry
(`sh` argv, options parsed once) serves `startFile`, `sh file` and `sh -c`. In the COI Workbench
a node-entry Worker runs the file; a top-level `exec node file` continues that Worker as the
program (same pid, ppid, stdio), as `execve`. No kernel protocol change. Local `npx`
starts its program by this route too (2026-12-30).

A sh file runs on the line's own tree, `Runner` and commands (2026-12-24): one executor with the
`sh` dialect. In its Worker the shell stands on the process's own stdio (`processCommandIo`); its
programs are its children and read the same fd 0, each what it asks for. `exec` in the file's own
shell gives the process away (`Replaced`): to a sh file, which the same Worker reads next, or to
node with a file, options before it included; `node -e`, `-v`, a program on stdin, one with a
redirect of fd 0–2 in force and any other program run as the child of a sh that ends with it (one PID more than Linux). A host without that
Worker (no-COI, the in-process runtime) runs the file in the starting realm (`ChildCommandLookup`
`run`). An IPC channel to a sh file is refused by name.

A target is found by one physical resolver (`program-dirs.ts` `reach`, what `execve`/`open` do:
links followed, `..` after a link physical), shared by `sh file`, `command -v`, `test`, the child
lookup, a typed line, `env` and `#!/usr/bin/env`; once: what was found is what starts
(`ChildCommandIo.spawn`'s `found`). Its argv is built once, in `startFile`, as the kernel builds it
for a `#!` file: interpreter, its words, the pathname as written, the caller's arguments; node gets
its argv as written in its physical cwd and finds its script itself.

What rifty lacks in a file → named refusal before the first effect, wherever it stands in the text, on
that sh's stderr, status 1, as of a `sh -c` line; a typed file is refused before its sh starts. To the
program that started it the sh is a child that failed. What needs no text to see (an interpreter form or
sh option rifty lacks, an IPC channel) is refused at the start: `spawn` throws. A
command's own missing option or form (`sed 1d`) → when that command runs, since its words are known
only then. A syntax error is dash's message and status 2, but nothing before it runs (dash runs the
lines above). Differences: `backlog/shell/sh-executor-dash-differences`.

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

- 2026-12-28 — exec lookup no longer parses the file: `spawn` of one with a lack in it threw `NotImplementedError`, now its sh tells it (stderr, status 1). The parser left the start set (−6.7 KB gzip of 596 KB) and a good file is parsed once, not twice.
- 2026-12-24 — sh files moved onto the line's executor; the generated command tables (`script-commands.ts`) and their admission check are deleted.
- 2026-12-23 — typed lines, no-COI commands, `sh -c` and npm lines run on this tree and `Runner` with a dialect (`bash` for a typed line, `sh` for the rest); the flat line path and public `tokenize` are deleted. Whole-line refusal before any effect stays. Pipelines still run stage by stage.
