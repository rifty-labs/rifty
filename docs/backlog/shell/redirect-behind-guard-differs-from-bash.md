---
area: shell
status: draft
title: "A redirect behind a host mutation guard: a read in the same turn misses its bytes"
created: 2026-12-26
why: "behind a guard (every Workbench shell) a redirect's bytes reach the store after bash's write would, so a read the same command makes in that turn misses them"
sources: [docs/adr/perf/0667-an-owner-write-whose-every-stage-answers-synchronously-is-answered-in-its-turn.md, docs/backlog/shell/bash-line-differences.md]
code: [packages/shell/src/fds.ts]
---

## Context

Found reviewing PR #1603 (ADR-0667). Probe: `Shell` over `MemoryFsSync`, `log` empty, `cat missing
log 2>log`; oracle bash 5.2.21.

| guard | stdout |
|---|---|
| bash; rifty, no guard | `cat: missing: No such file or directory\n` |
| rifty, guard answering in its turn | `""` |
| rifty, guard answering later (`setTimeout`) | `""` |

`FileSink` sends a turn's chunks at the end of the turn (ADR-0667 batching) or once the guard
answers; a read before that sees the store without them. Main: a guard answering later behaves as
the last row; main's owner guard took 19 turns before applying (ADR-0667 §Context), so Workbench
shells were already there. A guard answering in its turn wrote at once on main.

The fixture runner runs ordinary rows behind an async guard too (`command-lines.test.ts`); no row
reads a file its own redirect writes in the same command. The cross-redirect order behind an async
guard is declared in `bash-line-differences.md` (`cmd >> f 2>> f`).

## Question

What makes a redirect's bytes visible to the same command's next read behind a guard that may
answer later, and what does it cost against ADR-0667's batching (one mutation per turn's chunks)?
