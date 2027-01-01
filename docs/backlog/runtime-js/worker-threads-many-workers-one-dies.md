---
area: runtime-js
status: draft
title: With about 70 `worker_threads` Workers alive, one dies without a message
created: 2026-12-23
why: A program that keeps many Workers (a wasm thread pool) loses one to an error with no text, and the run with it; in Node it finishes
user_story: As a dev running pnpm 12 (`@pnpm/wasm`) in rifty, I want `add express` to finish, but today a Worker dies while packages download and the command hangs
sources: ["pnpm 12 survey stop 2 (`server.unref()`, closed by PR #1027)"]
code: [packages/kernel/src/spawn-worker.ts, packages/runtime-js/src/builtins/worker_threads-kernel.ts]
---

## Context

Chromium Workbench, 2026-12-23, `@pnpm/wasm` 12.30.1 `add express`, on `main` 07a9ef608 with `fs.link` `EPERM`, #1027 and #1046
merged; the probe dropped the `user-agent` header (#1029) and reopened a file after `rename`.

```
[30016] fs {"openSync":487,…,"writeSync":337,"renameSync":41,…}
Progress: resolved 0, reused 0, downloaded 6, added 0
Worker terminated by an uncaught error
T 33345 worker 70 exit 1        (then 69, 68, … 1 within 260 ms)
uncaught Error: Worker stopped with exit code 1
    at Worker.eval (…/@emnapi/wasi-threads/dist/wasi-threads.js:408:37)
```

- `add` then hangs. Two runs without the `rename` step lost Workers the same way at thread ids 51–77.
- Node v24.16.0, same package and command: at most 39 Workers alive, exit 0 in 2–5 s.
- The first line is `spawn-worker.ts` `onError` for an `error` event with neither `message` nor `filename`. A Worker script the
  browser failed to load gives such an event; not checked here. The machine was loaded (load average 60–95).

2026-12-29, `main` fe984d80d3, Chromium Workbench under Playwright, the owner's Workers served from sources by vite
(`sourceWorkerAssets`): a program that starts 8 idle `worker_threads` at once loses 2–3 of them the same way (exit 1, that line on
stderr, the `Worker`'s `'error'` listener not called), 4 runs of 4 (two on `main`, two on a branch that
changes only the VFS mirror); 6 at once, reading files, lost none in 2. The same program on the published
Worker graph: none lost of 8, 2 runs of 2. That fits a script the browser failed to load; which request failed was not looked at.

Unknown: which Worker died first and why; why more Workers live than in Node (slower file calls keep more of pnpm's blocking
threads busy is a guess); the count at which it starts without pnpm.

Look again after the change of how Workers are started (Tailwind 4 work): it changes who creates them.

## Challenge

challenge: 2026-12-23 — finding capture; no premise critic
