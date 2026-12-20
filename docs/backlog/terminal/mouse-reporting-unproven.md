---
area: terminal
status: draft
title: Mouse reporting in the Workbench terminal has no end-to-end proof
created: 2026-12-19
why: its Chromium e2e and the `mouse-demo` registration went in f03ac50a5; nothing has shown a click reaching a program since
user_story: As a user running a mouse-aware TUI in the Workbench terminal, I want my clicks to reach it as xterm mouse reports, but today no test shows whether they arrive
sources: [docs/adr/terminal/0122-raw-stdin-and-mouse-reporting.md, docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/backlog/terminal/raw-stdin-deferred-items.md]
code: [packages/shell/src/commands/mouse-demo.ts]
---

## Context

- ADR-0122's proof was a Chromium e2e that typed `mouse-demo`, clicked, and
  waited for `mouse \x1b[<…M`. f03ac50a5 (the visible terminals replaced the
  repl) removed `mouse-demo`'s playground registration and left
  `tests/e2e/terminal-mouse-reporting.spec.ts` an empty `test.skip`
  ("foreground stdin is not wired …"). #929 deleted that stub. Its reason had
  long been out of date: stdin reaches Workbench children since ADR-0230, and
  is a raw-capable TTY since ADR-0619 (#915).
- What is unproven is mouse reporting itself. A program writes DECSET
  1000/1002/1006 to stdout, then reads raw stdin. No browser test checks that
  xterm's report for a click reaches it, byte for byte, through the discipline
  (raw) and the session transport. What does exist is node-unit coverage of
  terminal-side `onBinary`/SGR → `onRawInput`
  (`packages/terminal/src/terminal.test.ts`).
- Until #929, `terminal-features.md` ticked the feature `[x]` on the empty
  stub. ADR-0122 carries a correction.
- `mouseDemo` is public API of `@riftydev/shell` (unit-tested). No rifty
  product registers it. It reads without `ctx.signal`
  (`raw-stdin-deferred-items.md` #915 nit).

## Question

Do mouse reports reach a raw-mode program on the Workbench terminal? Are they
the bytes the same program reads for the same click under xterm.js on a real
PTY?

Not yet measured. The oracle would be:
- a Node 24.16.0 program writes `\e[?1000h\e[?1006h`, sets raw mode, and
  prints the hex of what it reads for one click;
- the program runs both in the Workbench and under xterm.js on a real PTY;
- both terminals have the same grid and cell size, because SGR coordinates
  depend on them.

Whether the Workbench registers `mouse-demo` again is a separate choice. It is
a product command, not the proof.
