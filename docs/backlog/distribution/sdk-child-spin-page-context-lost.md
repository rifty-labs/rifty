---
area: distribution
status: draft
title: Why does a project command whose spawned child runs a 30 s busy loop show no parent output, and the page lose its execution context when the loop ends?
created: 2026-12-20
why: A host page that loses its context when a guest child process finishes a CPU-bound loop loses its sandbox and UI state
sources: [PR #980 review probe on origin/main e38b1c978 (uncommitted), 2026-12-20]
---

## Question

What destroys the page's execution context in the probe below, and does the parent's
output get produced and lost, or never produced? The answer decides whether this is a
product defect, and where it sits.

## Context

Not explained. Observed 2/2 on `origin/main` e38b1c978 (no-COI lane, Chromium,
Playwright 1.60, macOS, Apple M3 Pro, 2026-12-20).

- The sandbox comes from `createSandbox({ requireCrossOriginIsolation: false,
  skipServiceWorker: true, storage: { namespace: <fresh>, persistence: 'required' } })`.
- Project `/app` holds two files:
  - `spin.cjs`: `const t=Date.now();while(Date.now()-t<30000){}`
  - `parent.cjs`: `require('child_process').spawn(process.execPath,['spin.cjs'],{stdio:'inherit'});setTimeout(()=>console.log('GO'),500)`
- `project.run('node parent.cjs')` runs, with an `onOutput` listener that waits for `GO`.

What was seen:

- `GO` was not observed through `onOutput`. Whether the parent's timer ran is not
  established.
- At 30.2 s, about when the loop ends, the `page.evaluate` awaiting `GO` failed with
  "Execution context was destroyed, most likely because of a navigation".
- The vite server log shows no reload.

Same probe without the child (`node -e "console.log('GO'); <30 s loop>"`): `GO`
arrives and the page survives, 16/16. The repro has a user-action path: a host
runs the command above.
