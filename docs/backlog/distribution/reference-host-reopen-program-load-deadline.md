---
area: distribution
status: draft
title: No-COI reference host's reopened sandbox once missed the program-load deadline under 4 pinned CPUs
created: 2026-12-23
why: Seen once locally (1/100), not seen in CI; it is unknown whether a slow machine or a loaded CI runner reaches the same `SandboxProgramLoadError`, which would show up as a red of this spec's test id (#1006).
sources: [https://github.com/rifty-labs/rifty/pull/1018, https://github.com/rifty-labs/rifty/issues/1006, docs/adr/distribution/0620-no-coi-ready-does-not-wait-for-what-runs-a-program.md]
code: [tests/no-coi/reference-host-open.spec.ts, packages/workbench/src/workers/no-coi-owner-core.ts, packages/runtime-js/src/internal/worker-startup-options.ts]
---

## Context

Found while reproducing #1006 for PR #1018. It is a different signature from #1006, and #1018 does not chase it.

Run: main `6614e72af`, Chromium 148.0.7778.96, no-COI dev server (`vite.no-coi.config.ts`). The whole
run, browser included, was pinned to 4 CPUs (`taskset -c 0-3`). Flags: `--workers=1`,
`--repeat-each=100`, `DEBUG=pw:browser`. Result: 3/100 failed.
- 2 were #1006's browser SIGTRAP.
- 1 was this one: repeat 6, 48.8 s, at `reference-host-open.spec.ts:103`.

That run still registered the old derived `sw.js` URL, which the dev server answered as HTML;
#1018 changed it to `/sw.js`.

The value of `result.reopened` came from the trace. The program is `node main.cjs` on the second
`openReferenceHost` after `toolchain.open({ cwd: '/project' })`:

```
status: 'failed', exitCode: null, stdout: '', stderr: '',
effects: { applied: 'no', persistence: 'unknown' }, worker: 'retained',
error: { name: 'SandboxProgramLoadError', message: "What runs a Node program did not load
  (not within the sandbox's startupTimeoutMs). This Worker cannot fetch it again:
  sandbox.restart() opens one that does." }
```

This is ADR-0620's loud failure. What runs a program had not landed within what was left of
`startupTimeoutMs`, which defaults to 10 s (`DEFAULT_STARTUP_TIMEOUT_MS`). The deadline races the
program chunk together with the child entry, and the error does not say which one was late. The
spec passes no `startupTimeoutMs`.

The page log shows the same slowness, measured by the `[rifty] service worker registration
failed` messages:

| Interval | Failing repeat | Passing repeats 0–5 |
|---|---|---|
| `[vite] connected` → first opening's message | 13.5 s | 1.6–5.1 s |
| first opening's message → reopening's | 13.7 s | 1.2–3.2 s |

Not seen elsewhere, at the 4-CPU pinning unless noted:
- unpinned, main: 0/40;
- main's HTML SW URL + `PLAYWRIGHT_DISABLE_SERVICE_WORKER_NETWORK`: 0/100;
- #1018: 0/150.

The CI sightings of this test id (#972, a duplicate of #1006; runs 50644735392, 51196231944)
are all `page.evaluate: Target page… closed`, never `:103`. Related but a different path:
`no-coi-failed-replacement-reason-lost.md` (a missed `startupTimeoutMs` on a loaded machine,
Worker replacement).

## Question

Is this reachable outside a run starved to 4 CPUs? For example, a loaded CI runner on the
unbundled dev lane, or a user's slow machine on the packed build. If it is, which should change:
the spec's environment, the product's default deadline, or nothing, with the failure accepted
as the documented loud outcome?
