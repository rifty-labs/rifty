---
area: runtime-js
status: draft
title: "util.styleText differs from Node 24.16.0: hex formats, nested reopen, default stream's process"
created: 2026-12-20
why: three observable styleText gaps rifty main already has (found by PR #982 review); no shipped package is known to hit them yet (pnpm 11.5.2's @inquirer/core uses named formats, the default stream, nesting only with distinct close codes)
sources: ["PR #982 cross-review round 1 (2026-12-20)"]
code: [packages/runtime-js/src/builtins/util.ts]
---

## Context

Finding. Node v24.16.0 (the `stream` option — any Node or web stream, `null` → stdout — landed with PR #982, parity `tty/color-depth-pipe` `streams`):

- hex formats: `styleText('#ff0000','x',{validateStream:false})` →
  `"\u001b[38;2;255;0;0mx\u001b[39m"`; rifty's `STYLE_CODES` has none (`ERR_INVALID_ARG_VALUE`).
- nesting (`env -i FORCE_COLOR=1`): `styleText('green','a'+styleText('red','b')+'c',
  {validateStream:false})` → `"\u001b[32ma\u001b[31mb\u001b[32mc\u001b[39m"` (Node's
  `replaceCloseCode` reopens green); rifty leaves `c` uncoloured.
- default stream: util.ts takes it from `activeProcess()` (`globalThis.process`), so in a
  same-realm child of a TTY parent it is the parent's TTY stdout (reviewer-traced, not yet a
  parity row). Since PR #982 the env side of the rule reads the child's process
  (`tty-colors.ts` `publicNodeProcess()`); the stream choice is main's.
- table: Node builds its style cache from `util.inspect.colors` at first use and lists
  `ObjectGetOwnPropertyNames(inspect.colors)` in the format error; rifty's `STYLE_CODES` is its
  own copy, so a guest's edit of `inspect.colors` (since the inspect `colors` PR, Node's table) is
  not seen by `styleText` (code reading, no parity row yet).

compat: package-tooling.md «TTY/color formatter surface» ⚠️ links here.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
