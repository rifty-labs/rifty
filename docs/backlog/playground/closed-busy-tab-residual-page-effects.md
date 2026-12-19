---
area: playground
status: draft
title: Page calls on a terminal tab can leave unhandled rejections, and a closed busy tab can write to its unmounted xterm
created: 2026-12-18
why: Fire-and-forget terminal input, resize and stop calls have no rejection handler; since PR #928 lets a running tab close, more of them can reject or throw (closed tab), and a node-cli tab closed while running gets one more write after its xterm was disposed
sources: [PR #928 R1-R3 reviews (Gemini 4 Neon, GPT 6.3 Astra)]
code: [apps/playground/src/adapters/playground-terminal-ui.ts, apps/playground/src/adapters/playground-app.tsx, apps/playground/src/components/TerminalPanel.tsx, apps/playground/src/ai/playground-agent-host.ts]
---

## Context

Read from source at `f80b618e3`. Not yet observed in a browser.

- `playground-app.tsx` `onSignal`, `onRawInput` and `onResize` call
  `void bound()?.terminal.stop/write/resize(…)` with no rejection handler.
  `apps/playground/src` registers no `unhandledrejection` handler.
  - These calls already rejected on main: Ctrl+C rejects queued input with
    `stop requested` (`rejectInput` in `stop()`), and a run's exit rejects
    pending input and resize (`project-terminal.ts`).
  - PR #928 adds the busy-tab close. An in-flight call then rejects with
    `ClosedHandleError`. A call on the closed id throws `Unknown terminal`
    synchronously from `get(id)`.
  - Not every rejection goes unhandled: a queued write or resize returns a
    `deferred()` promise, which already carries a no-op `.catch`
    (`project-terminal.ts`). Unhandled are the immediate `Promise.reject(…)`
    returns (write after stdin ended, resize after the run left
    `claimed`/`admitted`) and the synchronous `get(id)` throw.
- `playground-agent-host.ts` `shell`: the abort listener calls
  `void options.terminalUi.stop(id).catch(…)`. If the user closes the busy
  Agent tab and the agent aborts before its command settles, `get(id)`
  throws synchronously inside the listener, before `.catch` is attached.
- `playground-terminal-ui.ts` `closeSession()` keeps `state.writer`. If a
  node-cli project tab (the `cli-report` preset) is closed while it runs,
  the run exits and `settle()` writes `[cli] completed with exit code …`
  through that writer. The writer belongs to the unmounted `TerminalPanel`,
  so the write goes to the `RiftyTerminal` that its `onCleanup` disposed, and
  it schedules another buffer refresh.

## Question

- What does each case cost observably: a `pageerror` or console error, an
  xterm throw after dispose, or nothing? `tests/e2e/terminal-close-hangup.spec.ts`
  records only error toasts, and its cli-report row closes the tab after the
  program exited. A probe has to listen for `pageerror` and console errors and
  close a running node-cli tab.
- Should a rejected input, resize or stop be dropped or reported, for a closed
  tab and for an ended run? Today a queued call is dropped silently and an
  immediate one goes unhandled.
- A line whose `pty:run-ready` is still in flight when its tab closes: the
  owner ran it, and `run.exitCode` later resolves with its real status, but
  `run.ready` already rejected with the terminal's `closingError`
  (`project-terminal.ts` `close()`). `runLine` settles on `run.ready`, so Terminal
  history records no status (read from source). Should history wait for
  `run.exitCode` instead?
