---
area: playground
status: draft
title: A late result ignores what the user did since
created: 2026-12-24
why: with Monaco loaded, a file read, diff or definition that answers late reopens a tab the user has closed or takes the focus from the tab they picked
user_story: As a developer clicking faster than the owner answers, I want my last action to hold, so a tab I closed stays closed and the one I picked stays in front.
blocked_by: []
sources: [PR-1503]
code: [apps/playground/src/components/editor-tab-state.ts, apps/playground/src/components/editor-host-core.ts, apps/playground/src/glue/ts-ls-monaco-providers.ts, apps/playground/src/adapters/playground-app.tsx, apps/playground/src/components/FileExplorer.tsx]
---

## Context

Before the editor is loaded a later pick, close or request cancels what still waits
(`editor-tab-state.ts` `later`). A change to the files does not: a diff asked for before its file was deleted, or a
file being renamed while an archive is imported, still tries to open. In the loaded editor a late result is always carried out, as before
PR #1503. Reproduced there in vitest over the editor core:

- a file or diff that answers late takes the focus from a tab picked since;
- HEAD diff of A open, asked for again, closed before the SCM refresh ends: it comes back;
- go to definition from A into B, B closed before TypeScript answers: `ensureModel` puts B back;
- HEAD diff of A asked for, the last other tab closed, the HEAD read fails: A's tab is there, none is active,
  the editor is empty;
- the same diff asked for twice, answers in reverse order: the older bytes stay (order at the core's boundary;
  not seen from the real transport).

Reproduced in Chromium (H05 probe, main 7b613412fa; same hold as `tests/e2e/editor-tab-late-read.spec.ts`): Project Files
starter, editor loaded, `workspace.css` tab closed; the owner's `workbench:project-vfs-read-file` for `workspace.css`
held at the page's `postMessage`, `workspace.css` clicked in the tree, then `project.json` — it is in front; the held
read let go: once its answer reaches the page `workspace.css` is in front. A request asked for before the load is
cancelled by one after it (H05); both after the load is this item.

Left by H05 (PR #2194). The first two are the same on main 7b613412fa, from vitest probes over the tab state and the
editor core, not checked in Chromium:

- Compare with HEAD asked for before the load. `wanted()` is checked once, before `openWorkingDiff`
  (`editor-host-core.ts`) starts its git read in the loaded editor. Probe: `wanted = later()`; load; `wanted()` →
  `openWorkingDiff({ path: c, ref: 'HEAD' })`; b asked for and opened (or `select(b)`) → b in front;
  `readGitOriginalText` resolves → `diff:HEAD:c` in front.
- A file created, or the active file renamed, before the load, the change ending after it: `openEditorFile` asks `later`
  again, now in the loaded editor. Probe: `open = afterMutation(openEditorFile)`; load; change ends → `open(new)`; b
  asked for (or picked) during that read → b in front; the read ends → `new` in front.
- What opens nothing also cancels a file waiting from before the load: a folder created, a folder or a file that is not
  active renamed (`FileExplorer.tsx` `submitEdit` asks `onOpenLater` for each). Done before the load: so on main; done
  after it: since H05. A file asked for in the loaded editor is not cancelled.
- The request after the load cancels the earlier one for good, since H05; on main the earlier file opened. A file created,
  or the active file renamed, before the load, another file asked for after it while the change still runs: the new file
  does not open, the renamed file's tab does not come back. The later read fails: neither file opens.

The simple rule does not fit here as it is: two quick clicks in the tree would open only the second file, and
closing an unrelated tab would lose the tab of a file being renamed. A pick should send the late tab behind, a
close of the same tab should drop it, a repeat should replace the earlier request.
