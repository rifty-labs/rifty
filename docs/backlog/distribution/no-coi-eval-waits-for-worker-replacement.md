---
area: distribution
status: draft
title: "No-COI: `runtime.eval` during a Worker replacement rejects instead of waiting"
created: 2026-12-25
why: "a page that evaluates while the SDK replaces its Worker gets `SandboxRestartBusyError` for a replacement it did not ask for"
user_story: "As an embedder on a page without cross-origin isolation, I want `runtime.eval` to run in the new Worker when it comes during a replacement, but today it rejects and I must retry."
sources: [PR #1475 review, probe 2026-12-25 in Chromium without COI]
code: [packages/rifty/src/sandbox.ts]
---

## Context

Three paths replace the Worker (`replaceWorker`): `sandbox.restart()`, a project command that leaves a
port or a lost slot (`worker: 'replaced'`), and a `runBin` that leaves a request or a bind open, or a
lost slot (`retire`). Meanwhile `assertOperable` refuses `runtime.eval`: `SandboxRestartBusyError`
until the new Worker is restored, about 2 s in the dev build. An eval already sent to the old Worker
rejects with `WorkerTerminated`. The page asked for the first path only.

## Question

An eval that comes during a replacement waits for the new Worker on all three paths. Whether the one
already running still rejects (its effects are unknown), and whether `fs` and `toolchain` calls wait
too. Acceptance: a no-COI row per path, an eval sent during the replacement runs in the new Worker.
