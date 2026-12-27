---
area: terminal
status: draft
title: xterm 5.5.0 retains resize listeners and can read a disposed viewport
created: 2026-12-27
why: Remounts accumulate device pixel ratio monitors and immediate disposal can raise a page error
sources: [packages/react/package.json, packages/terminal/package.json, apps/playground/package.json]
code: [packages/react/src/terminal-view.ts, packages/terminal/src/terminal.ts, apps/playground/src/components/TerminalPanel.tsx]
---

## Context

Chromium 148.0.7778.96, Node 24.16.0, `9e62aa40d4`. Run
`node tests/integration/workbench-packed-consumer.mjs --embed-only --keep`.
In the built React host, count `resize` listeners on the host window with
CDP `Runtime.evaluate('window')` and `DOMDebugger.getEventListeners`.
One after startup. Close and reopen the terminal four times, waiting for
Vite output each time. Five after closing the fifth view. Close the project,
wait for zero workers and run `HeapProfiler.collectGarbage`. Still five.

Isolated control in fresh Chromium, load the npm archive's `lib/xterm.js`
without add-ons. Count before and after each of five iterations of
`const t = new Terminal(); t.open(document.body); t.dispose()`, then after GC.
5.5.0 gave 0, 1, 2, 3, 4, 5, 5. 6.0.0 gave zero throughout.

In 5.5.0 `src/browser/services/CoreBrowserService.ts` disposes the event
forwarder but leaves `ScreenDprMonitor` listening. 6.0.0 registers the monitor
for disposal. Counts measure listeners, not retained projects or workers.

Another 5.5.0 disposal fault in packed React at `cbb769fdac`, same Chromium.
Keep one view live. Use React `flushSync` to mount a second. From a
`MessageChannel` task, unmount it with `flushSync` as soon as its shadow
root contains `.xterm-screen`. Five of five attempts raised a page
`TypeError` reading `dimensions` in `Viewport.syncScrollArea`. Zero of five
with a zero-delay timer before unmount. The constructor in
`src/browser/Viewport.ts` schedules that callback without cancelling it
on disposal. Check both faults when evaluating an upgrade.

React disposes xterm directly. Playground's TerminalPanel does so through
`@riftydev/terminal`. Both use 5.5.0. Only React and bare xterm measured.
At the next shared terminal dependency review, a coordinated upgrade is a
candidate. FitAddon 0.10.0 requires xterm `^5.0.0`. Check the other add-ons,
Playground CSS and both consumers before drawing conclusions from 6.0.0.
