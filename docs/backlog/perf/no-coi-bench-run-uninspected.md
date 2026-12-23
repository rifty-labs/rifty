---
area: perf
status: draft
title: bench:no-coi-build run times apply, install and build under Playwright's inspector
created: 2026-12-23
why: Playwright's `Runtime.enable` on page and workers makes V8 capture a detailed stack for every error made, re-parsing whole files, so `run`'s step times carry a tax users never pay and a diff that moves an error-making line between chunks biases a head/base ratio.
epic: no-coi-composable-sandbox
sources: [PR #1008 (boot pairs run uninspected; probe 0/8 vs 8/8 re-parsing loads per storage), capability-builds/e1-evidence/inspector-gate.md]
code: [tools/perf/src/no-coi-build-browser.mjs, tools/perf/no-coi-build.mjs]
---

## Context

Boot pairs (`bench:no-coi-build pairs`) run uninspected since PR #1008: `launchUninspected`
starts Chrome without Playwright, browser-level CDP only, the page reports ready in its title.
`run` still launches with `chromium.launchPersistentContext` and drives the page with
`page.evaluate`, so its `applyMs`, `installMs`, `buildMs` (and `bootMs`) include the capture: on
6614e72af 3 whole-file re-parses per boot (~13 ms); every error made and caught during a build pays
the same.

By reading (not built): `run` can be taken the same way. `Runtime.evaluate` on the page session
`attachCdp` already auto-attaches does not turn the capture on (only `Runtime.enable` / `disable` /
`setMaxCallStackSizeToCapture` call `V8Debugger::setMaxCallStackSizeToCapture`), so the `bench.*`
calls move from `page.evaluate` to `Runtime.evaluate` (`awaitPromise`, `returnByValue`; the project
files inline in the expression). The worker sessions already use only
`HeapProfiler.collectGarbage` / `Runtime.getHeapUsage`. What Playwright gives today moves: the
COOP/COEP header check to the server (it sends none) or the page (`crossOriginIsolated` check
exists), `pageerror` / `crash` to the evaluate's exception and `Target.targetCrashed`. About 60–80
lines replacing the Playwright launch in `runScenario`. The traced run (paused workers, `Network`)
is not timed and can stay as is.

`run`'s times would then stop comparing with every earlier result file and with the times a goal
invariant quotes (goal I3 numbers); bytes and `dist` are unaffected, `perf/no-coi-build-baseline.json`
holds no times. The launch's own cost is open: at load ~8 the minimal-switch uninspected boot took
122 ms median vs Playwright's 76 (`--disable-field-trial-config` alone: 101; all of Playwright's
switches, uninspected: 85.5), one unquiet probe — the quiet A/B is PR #1008's.

## Question

Take `run` uninspected (and with which launch switches, by the boot pairs' evidence), accepting that
its times restart from a new first file?
