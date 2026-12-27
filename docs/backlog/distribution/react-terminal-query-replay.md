---
area: distribution
status: draft
title: Split and remounted React terminals repeat replies to guest queries
created: 2026-12-27
why: Each view can send the guest extra stdin bytes for a single cursor position query
sources: [tests/integration/fixtures/terminal-io.html]
code: [packages/react/src/terminal-view.ts]
---

## Context

React bindings, when supporting guests that query the terminal. Each xterm
answers independently via `onData`. Replaying output also reissues the query.
The reference install and Vite startup need no cursor query.

Packed Chromium repro at `3f06815c13` with xterm 5.5.0 and the terminal I/O
fixture. After `keys += bytes.toString('hex')` in the guest Vite config add
`if (keys === '61') process.stdout.write(String.fromCharCode(27) + '[6n')`.
With both terminals mounted type `a`, then change only the split view's React
key. Observed stdin hex `61`, then `1b5b31353b3152` twice for the one live
query and once more on remount. No further keystrokes.
