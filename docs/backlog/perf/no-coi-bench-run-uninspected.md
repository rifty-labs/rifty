---
area: perf
status: draft
title: bench:no-coi-build run times apply, install and build under Playwright's inspector
created: 2026-12-23
why: Playwright's `Runtime.enable` on page and workers makes V8 capture a detailed stack for every error made, re-parsing a module's whole file for its frame, so `run`'s step times may carry a cost users never pay (counted for boot only) and a diff that moves an error-making line between chunks can bias a head/base ratio.
epic: no-coi-composable-sandbox
sources: [PR #1008 (boot pairs run uninspected; probe 0/8 vs 8/8 re-parsing loads per storage), tools/perf/no-coi-build/README.md §"Not slower"]
code: [tools/perf/src/no-coi-build-browser.mjs, tools/perf/no-coi-build.mjs]
---

## Context

Boot pairs (`bench:no-coi-build pairs`) run uninspected since PR #1008: `launchUninspected`
starts Chrome without Playwright, browser-level CDP only, the page reports ready in its title.
`run` still launches with `chromium.launchPersistentContext` (`headless: true`, no channel:
Playwright's headless shell, not the full Chrome for Testing binary `pairs` starts), and Playwright
sends `Runtime.enable` to the page's and every worker's session, so its `applyMs`, `installMs`,
`buildMs` (and `bootMs`) include the capture for whatever errors those steps make. Counted on boot
only, on the full binary: 3 whole-file re-parses per boot (~13 ms) under Playwright, 0 uninspected
(PR #1008, memory and OPFS); the build steps and the headless shell are not counted.

At source (V8 `v8-runtime-agent-impl.cc`): only `Runtime.enable`, `disable`,
`setMaxCallStackSizeToCapture` and a session restore with `Runtime` enabled set the capture;
`Runtime.evaluate` and `Runtime.callFunctionOn` (what `page.evaluate` sends) do not, nor do the
commands of `run`'s own sessions (`attachCdp`: `Target.setAutoAttach`,
`HeapProfiler.collectGarbage`, `Runtime.getHeapUsage`; traced runs also `Network.enable`,
`Runtime.runIfWaitingForDebugger`). Playwright's `pageerror` comes from `Runtime.exceptionThrown`,
which needs `Runtime.enable`: without Playwright an error outside the awaited call goes unseen
unless something else reports it.

Times compare only within one machine and session (README, top), and each `run` executes its own
tree's bench code (README §"Not slower"): until base is a commit with the change, every
apply/install/build pair would compare base under Playwright with head uninspected.
`perf/no-coi-build-baseline.json` holds no times. Unquiet A/B (PR #1008, memory, 10 pairs, none
quiet, load 3–19; record outside the repo): base medians 137.6 ms with minimal switches, 110.1 with
`--disable-field-trial-config` (`pairs`' launch), 81.5 under Playwright (full binary).

Also open for both commands: ordinary pairs have no command for the `dist` hash (`distHash` is
internal to `pairs`); no in-repo row proves "uninspected" (the trace gate that counts re-parses is
PR #1008's probe, outside the repo).

## Question

Should `run`'s apply, install and build times be taken with no inspector attached, as boot pairs
are?
