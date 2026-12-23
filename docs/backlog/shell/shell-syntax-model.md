---
area: shell
status: draft
title: Terminal highlighting reads the line with the shell's own parser
created: 2026-06-25
why: execution, validation and command-position completion share `script-syntax.ts`; `shellLineHighlightSpans` still scans quotes and operators by its own rules, so colours can disagree with what runs
sources: [docs/backlog/terminal/reference/terminal-ux-research-2026-06-08.md]
code: [packages/shell/src/language-service.ts, packages/shell/src/script-syntax.ts]
---

## Context

`scanLine` gives the command offsets and whether the input is unfinished. The highlighter needs spans
of quoted parts, expansions, operators and here-document bodies from the same tree. Cosmetic: no
command runs differently.
