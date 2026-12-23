---
area: shell
status: draft
title: Redirect forms `<>`, `{fd}>f` and `N>&M-`
created: 2026-11-17
why: these three fd redirects are named refusals (`shell.fd-redirect`); every other form runs as bash's
sources: [packages/shell/fixtures/bash/command-lines-bash-5.json, docs/public/compat/shell.md]
code: [packages/shell/src/script-syntax.ts, packages/shell/src/fds.ts]
---

## Context

Fixture rows `fd-read-write` (`echo x <>f` → stdout `x`, empty `f`) and `gap-move-fd`. `<>` needs one
descriptor that reads and writes at one offset. No line of the collected corpus uses them.
