---
area: playground
status: draft
title: Status bar names Plain text for a selected file until Monaco shows it
created: 2027-01-01
why: while the editor loads, the status bar states a language the selected file does not have
sources: [CI run 53082159721 job 164375469934 trace (e2e-chromium light 4/4), tests/e2e/playground-compact.spec.ts]
code: [apps/playground/src/adapters/playground-app.tsx, apps/playground/src/components/editor-host-core.ts, apps/playground/src/components/StatusBar.tsx]
---

## Context

Observed in the trace of red `playground-compact.spec.ts` › «compact status identifies the storage at
risk and formats the language name» (slow runner, shard 42 min). After picking the Project files
starter the `main.js` tab is selected and the editor area is empty while Monaco mounts; the status
bar reads «Plain text» (title without a file name). Workspace owner visible at t≈927.5 s, first frame
with `main.js` in Monaco t≈933.4 s: ~6 s of the wrong label.

- `playground-app.tsx:164`: `activeLang` starts as `'plaintext'`; only `onActive` changes it.
- `editor-host-core.ts` `syncActiveEditor` → `publishActiveInfo` calls `onActive` only once the
  editor and the tab's model both exist (`if (!editor || !model) return`).

The e2e test now waits for the editor's first line before reading the label, so it checks the label
after the model is shown; this window is not covered by any test.
