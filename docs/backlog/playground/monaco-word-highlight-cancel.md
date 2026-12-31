---
area: playground
status: draft
title: Switching editor tabs can report an unhandled highlight cancellation
created: 2026-12-30
why: A quick edit and tab change can produce a page error in a working project
sources: [apps/playground/package.json, pnpm-lock.yaml]
code: [apps/playground/src/components/editor-host-core.ts, apps/playground/src/components/EditorHost.tsx]
---

## Context

Chromium 148.0.7778.96, Monaco 0.52.2. In Project files, type two spaces
at the start of a file and immediately switch tabs. Repeated across
`main.js`, `project-summary.js`, `workspace.css` and `project.json`,
Playwright saw `pageerror` and the page emitted `unhandledrejection`
with `Canceled`. All four files appeared in Changes.

Also reproduced with a separate `monaco.editor.create` on the same page.
Set its model, focus, set position to line 1 column 5 in `const name = 1`,
then set a second model in the same turn. `WordHighlighter.dispose` cancels
the pending 50 ms `Delayer` and its promise rejects without a handler.

Recheck on the next playground editor or Monaco update.
