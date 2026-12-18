---
area: terminal
status: draft
title: Ctrl+F/R/K/S reach a program reading the terminal instead of Playground shortcuts
created: 2026-12-18
why: Playground capture-phase handlers take Ctrl+F (find), Ctrl+R (history), Ctrl+K (palette) and Ctrl+S (save) before the terminal, so a program reading the terminal never gets those keys, where Node under a Linux PTY does
sources: [PR #915 R3 review finding B]
code: [apps/playground/src/components/TerminalPanel.tsx, apps/playground/src/adapters/playground-app.tsx]
---

## Context

Found by the PR #915 R3 review (terminal stdin as a TTY). It was kept out of the
terminal-close-hangup PR. Read from source on main `0f1419411`:

- `TerminalPanel.tsx` (around line 431), keydown handler: Ctrl/Cmd+R opens
  history search when the terminal has focus and history is non-empty. Ctrl/Cmd+F
  opens find when the terminal has focus or find is open. Ctrl/Cmd+Shift+P opens
  the palette when the terminal has focus. All call `preventDefault` and
  `stopPropagation`.
- `playground-app.tsx` (around line 1386), `onKey`, a capture-phase `window`
  keydown listener: Ctrl/Cmd+K toggles the palette and Ctrl/Cmd+S (no Shift)
  saves, always. Ctrl/Cmd+W closes an editor tab when one is active.
- Neither handler checks whether a command is running in the terminal.

Oracle: Node v24.16.0 under a Linux PTY, `setRawMode(true)`, keys
`06 12 13 0b 17` (^F ^R ^S ^K ^W) written to the master → the program reads
`0612130b17` in one `data` chunk. Cooked mode: `ab^R⏎` → echo `ab^R⏎ab⏎` (REPRINT),
the program reads `61620a`; `ab^Wz⏎` erases the word (WERASE) and the program
reads `7a0a`. Probe: a Python `pty` harness, review evidence
`codex-r3/more.txt` (outside the repo, not committed).

## Question

- Is any of these keys deliverable to a program on main, before #915 (raw mode
  and the line discipline)? If not, this item waits on #915.
- Which shortcuts may still win while a program reads the terminal (a Chromium-
  reserved key, a user-visible way out such as the palette)? That is a user
  choice, not decided here.
