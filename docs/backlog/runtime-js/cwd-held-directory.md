---
area: runtime-js
status: draft
title: A removed or renamed cwd stays walkable in Node (held directory) but not in rifty (a path)
created: 2026-12-09
why: "rifty's cwd is a path string; Linux holds the cwd's directory, so after it is removed Node still walks from it (`stat('.')`, `mkdir('../n')`) and `process.cwd()` throws ENOENT, after it is renamed `process.cwd()` is the new name — rifty answers from the stale name"
sources: [tools/node-parity-runner/cases/fs/link-walk-cwd-declared.test.ts, tools/node-parity-runner/cases/fs/link-walk-cwd.case.ts]
code: [packages/runtime-js/src/builtins/process-chdir.ts, packages/runtime-js/src/builtins/wasi.ts, packages/runtime-js/src/builtins/process.ts, packages/runtime-js/src/builtins/fs-path.ts]
---

## Context

Found by PR #733's matrix axis "relative paths, the cwd reached through a link". Node v24.16.0
(linux), cwd `w/a`, `fs.rmSync('..', {recursive: true, force: true})` from inside:

| Step | Node | rifty |
|---|---|---|
| `rm -rf ..` | `ENOTEMPTY`, syscall `rm`, path `..`; afterwards `w` holds only `n` | ok (afterwards `w` is `[]`) |
| `process.cwd()` | throws `ENOENT`, syscall `uv_cwd` | `'<root>/w/a'` (stale) |
| `fs.statSync('.')` | a directory (the held, removed one) | `ENOENT` |
| `fs.mkdirSync('../n')` | ok (`w/n` made: the removed dir's parent still walked) | `ENOENT` |

Renamed (cwd `w/a`, `fs.renameSync('<root>/w/a', '<root>/w/b')`): Node's `process.cwd()` is
`'<root>/w/b'` and `writeFileSync('x')`/`readdirSync('.')` act in `w/b`; rifty returns `'<root>/w/a'`
and both `ENOENT`.

The shell keeps its directory by name too. `cd bin`, `mv $HOME/bin $HOME/old`, then `bash foo`, or `bash -l foo` whose
profile does the `mv`: bash 5.3.9 runs the `foo` of the directory it holds; rifty answers 127, or runs that of a directory
moved to the old name (`packages/shell/tests/bash-program.test.ts`, "a gap with and without -l").

Pinned both ways in `link-walk-cwd-declared.test.ts` (both); the 12 matrix cells `* * .. rmRf` are
skipped in `link-walk-cwd.case.ts` for it. compat ⚠️: `docs/public/compat/process.md`.

The cwd is kept as a path (`process-chdir.ts`). `chdir` also holds the directory it landed on, an
open file (ADR-0645: `OpenFile.pathSync()` is its name now, `null` once removed); only a `node:wasi`
relative preopen opens from it (B07, parity `wasi/preopen-held-cwd`). Left: `process.cwd()`, `node:fs`
relative paths and `chdir` walk from the name (a removed cwd's walks need a store call by handle, not
by path); a cwd set by name (`spec.cwd`, `setProcessCwd`: the process's startup cwd) holds none.

Two directories since B07: cwd `w/a` by `chdir`, renamed to `w/b`, `w/a` made again. `node:fs` relative
paths act in the new `w/a`, a relative preopen in `w/b`; Node: both in `w/b`. Measured (v24.16.0 / rifty):

| Step | Node | rifty |
|---|---|---|
| `fs.writeFileSync('new')`, the guest reads `new` | its text | errno 44 |
| the guest writes `out`, `fs.readFileSync('out')` | its text | `ENOENT` |
| `in` in both directories, `fs.readFileSync('in')` | `w/b`'s | `w/a`'s, silently |
| `process.chdir('.')` or `'sub'`, then a preopen `.`, the guest writes | in `w/b`, `w/b/sub` | in `w/a`, `w/a/sub`, silently |

Before B07 the preopen went by name too: rows 1 and 2 passed, both sides in the wrong directory. Closed by
`node:fs` and `chdir` walking from the held directory.

Same class, no cwd involved, older than B07: `fd_filestat_set_times` on a preopen's fd goes by the fd's path
(`packages/runtime-wasi/src/syscalls/fd.ts`). Directory renamed after `new WASI`, its name made again: Node
changes the opened directory's times, rifty the new one's. `OpenFile` for WASI fds:
`runtime-wasi/wasi-fd-write-by-range`.
