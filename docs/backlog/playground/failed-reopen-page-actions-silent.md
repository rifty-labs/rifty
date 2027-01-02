---
area: playground
status: draft
title: After a failed reopen, Save as project does nothing and another starter replaces the scratch without asking
created: 2027-01-02
why: With no bound project the page's project actions either no-op silently or skip the Discard guard; a scratch that cannot open can be neither saved nor exported, and another starter replaces it without a prompt
user_story: As a developer whose scratch project fails to reopen, I want to keep a copy of it, but today Save as project does nothing, export is unavailable, and picking another starter replaces the scratch without warning.
sources: [docs/backlog/playground/reference/h60-failed-reopen-evidence.md, H60 (fix manager 2, 2027-01-02), review of #2353]
code: [apps/playground/src/adapters/playground-app.tsx, apps/playground/src/components/ProjectsTab.tsx, packages/workbench/src/workers/playground-project-authority.ts]
---

## Context

Observed 2027-01-02 on main `ed02364895`, Chromium, Playground with COI, a scratch edited and
made unopenable (a `.git/config` line git refuses), reload → launcher, scratch `ACTIVE`, toast
`Project reopen failed`. Evidence: `reference/h60-failed-reopen-evidence.md`. `bound()` is then
`undefined` (`createSignal<BoundProject>()`, `playground-app.tsx`). Then:

- `Save as project` → name → `Save project`: no toast, dialog stays (60 s). Code: `confirmSave`
  returns when `bound()?.context.plan.id !== 'scratch'`.
- New from starter with another starter (`node-worker`): opens with no Discard dialog; Projects
  then lists only the new scratch and its terminal sees only its own files — the edited scratch is
  gone. Code: `createScratch` of `playground-project-authority.ts` writes the new starter's tree
  over `scratch` (`role: 'replace'`) and retains no copy: **the edits are lost**. `onPickStarter` opens
  the `switch` dialog only when `store.dirty() && current?.id === 'scratch'` with
  `current = bound()?.context.plan`; unbound, it calls `createScratch` directly.
- Footer `Export archive`: disabled. Code: `archiveBlock` returns `Project unavailable` when
  `!bound()`; the scratch row has no row menu (`ProjectsTab.tsx`). So the unopenable scratch
  cannot be exported. (A closed saved project's row menu shows a separate declared gap: "Direct
  export of a closed project is unavailable…", `soon`.)
- Row menu of a saved project that is active but failed to open (review of #2353, read from code on
  main `bbd24cd9be`, not run): `Export archive` is disabled with the wrong reason — subtitle `Stop
  the server in Terminal`, title `Stop the separate server in Terminal before exporting.`
  (`ProjectsTab.tsx:268-282`). The page passes only `archiveBlocked={exportBlocked()}`
  (`playground-app.tsx:1808`), a boolean; the reason `archiveBlock` returns first here, `Project
  unavailable` (`:1134`), is dropped, and `ownerBlocked` (`projectAdmissionBlocked()`) is false once
  the owner is ready.
- `Escape` leaves the launcher open, no close button. Code: `closeLauncher` needs
  `bound() !== undefined`.

H60 makes the `.git/config` case open; the page behaviour stays for any project that fails to
open (e.g. `starter-initial-commit-git-refusal-keeps-project-closed.md`). Dedup: no item on page
actions without a bound project or on closed-project export (searched `Save as project`,
`Discard`, `onPickStarter`, `confirmSave`, `export` in `docs/backlog/`, traps, §Declined).
