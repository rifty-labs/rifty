---
area: playground
status: draft
title: The Source Control comparison names a change of permissions
created: 2026-12-28
why: After `chmod +x script.sh` the panel shows `M`, and the comparison it opens has two equal sides and no reason.
user_story: As a Playground user, I want to see what changed when I open a file marked `M`, but today a change of mode alone opens an empty comparison
sources: [PR #1902 review]
code: [apps/playground/src/adapters/playground-scm-diff-presentation.ts, packages/workbench/src/workbench/internal/playground-scm.ts, packages/workbench/src/workbench/internal/playground-session-tools-transport.ts]
---

## Context

One line does: the title of the comparison, `script.sh ↔ Working Tree (100644 → 100755)`. The tab and the label of the
active editor show it. `originalTitle` and `modifiedTitle` are passed on and shown nowhere.

`scm.diff` answers with bytes alone, and the transport admits only `source` and `bytes`: both need the modes, which
`git.diff` has (`oldMode`, `newMode`). 20–30 lines of source. Stage, unstage, discard and commit of a mode work.
