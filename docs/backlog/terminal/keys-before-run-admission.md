---
area: terminal
status: draft
title: Keys typed between a line's Enter and its run's creation are dropped
created: 2026-12-20
why: The playground's typed line is busy (keys go to its run) before the run exists; a key in that window throws and is lost, where bash's tty keeps it for the run or the next prompt
user_story: As a user typing `npm run build⏎npm test⏎` fast, I want every key to reach the run or the next prompt, but today a key typed while the terminal resizes before the run starts is dropped.
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt]
code: [apps/playground/src/adapters/playground-terminal-ui.ts, packages/terminal/src/terminal.ts, packages/workbench/src/workbench/project-terminal.ts]
---

## Context

Pre-existing on main, found in the PR #965 review (Codex, Gemini). `runLine`
awaits `state.terminal.resize(...)` (an owner round trip) before
`state.terminal.run(...)`. RiftyTerminal is already busy with
`busyReadsTerminal`, so a key in that window goes `onRawInput` → `ui.write` →
`ProjectTerminal.write` → `activeRun()` throws `has no active run` (unhandled
rejection); the key is lost. Typeahead replay (#965) runs lines back to back,
so a key typed during the replay meets the window once per line.

Repro (Codex, PR #965 r1): hold the resize ack for a replayed `echo ONE`, type
`e` → lost; the rest `cho TWO` runs as an unknown command. bash under a PTY: a
key typed right after `⏎` is in the tty, read by the run or by the next prompt
(readings `line`, `chain-second-start`).

Not reproduced in a rifty test yet; no compat row names it.
