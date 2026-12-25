---
area: shell
status: draft
title: Shell `git` in a Worker no rifty host set up throws `Buffer is not defined`
created: 2026-12-24
why: An embedder's `new Shell({})` in its own Worker runs `git add` into a ReferenceError; every rifty host installs Node's Buffer first, a bare Worker does not
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/backlog/shell/git-command-isomorphic.md, packages/shell/README.md]
code: [packages/shell/src/commands/git.ts, packages/git/src/fs-adapter.ts, tests/browser-unit/fixtures/replica-async-read-worker.ts]
---

## Context

Found while building the RED for ADR-0643 §7 (PR #1083, branch `t3/speed-opfs-drain-coalesce`).
Composition: a module Worker, `initBackend({ persistence: 'required', namespace })`, `new Shell({})`
(no `fileSystem`), real OPFS, Chromium 148 headless (`playwright.browser-unit.config.ts`).
`mkdir -p /w && cd /w && git init -q && echo hi > a && git add a && git status --porcelain` →
exit 1, stderr `git: Buffer is not defined` (3/3 runs, 2026-12-24,
`tests/browser-unit/replica-async-read.spec.ts` before its fixture installed Buffer). On main the
same line stops earlier (`fatal: not a git repository`, fixed by ADR-0643 §7), so it never got
here.

`@riftydev/git` runs isomorphic-git, which reads a global `Buffer`. Every rifty host installs
Node's Buffer before guest or shell code runs: the Workbench owner and kernel workers
(`worker-runtime-globals.ts` throws without it), the isolate guest (`entry.ts`). An embedder
Worker using `@riftydev/shell` directly does not. The shell README documents `new Shell(...)` with no
host prerequisite. The PR's fixture installs `@riftydev/runtime-js/builtins/buffer` the way hosts
do, so its row checks reads, not this gap.

Open: does `git` with the default in-memory mirror (no `initBackend`) fail the same way, and is the
fix shell or `@riftydev/git` taking Buffer from `@riftydev/io` / `runtime-js` instead of the
global, or a loud `NotImplementedError` naming the missing host global? Not reproduced outside this
composition.
