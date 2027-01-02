---
area: playground
status: draft
title: After a failed reopen, Save as project does nothing and another starter replaces the scratch without asking
created: 2027-01-02
why: With no bound project the page's project actions either no-op silently or skip the Discard guard; a scratch that cannot open can be neither saved nor exported, and another starter replaces it without a prompt
user_story: As a developer whose scratch project fails to reopen, I want to keep a copy of it, but today Save as project does nothing, export is unavailable, and picking another starter replaces the scratch without warning.
sources: [docs/backlog/playground/reference/h60-failed-reopen-evidence.md, H60 (fix manager 2, 2027-01-02)]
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
- `Escape` leaves the launcher open, no close button. Code: `closeLauncher` needs
  `bound() !== undefined`.

H60 makes the `.git/config` case open; the page behaviour stays for any project that fails to
open (e.g. `starter-initial-commit-git-refusal-keeps-project-closed.md`). Dedup: no item on page
actions without a bound project or on closed-project export (searched `Save as project`,
`Discard`, `onPickStarter`, `confirmSave`, `export` in `docs/backlog/`, traps, §Declined).

## Re-run on main `6221840470` (H71)

Chromium, Playground COI (probe `H71/h71-probe.spec.ts`, logs `probe-main-log*.txt` in the fixes-3 evidence). Cause on
this main (H60 merged): scratch `project-files`, terminal `echo <marker> > notes.txt; rm .git/HEAD`, reload → toast
`Project reopen failed: Playground project session-tools construction and cleanup failed`, launcher, `bound()` unset.
The data is still there at this point: the scratch row shows the dirty dot and `edited just now · not yet saved`,
`ACTIVE`; a second reload gives the same state. `store.dirty()` reads the catalog, not `bound()` (by reading). Loss
happens only at a later page action:

| Action (unbound, dirty scratch) | User sees | Data |
|---|---|---|
| New from starter, other (`cli-report`), launcher (palette: same `onPickStarter`, by reading) | no dialog, `New scratch from CLI report` | **scratch replaced, `notes.txt` gone** |
| New from starter, same (`project-files`) | `Starter open failed: …(same)` | kept (owner `preserveDirtySameStarter`) |
| Open scratch (`Open`) | `Project switch failed: …(same)` | kept |
| Open saved project `Alpha`, launcher (palette: same `onLauncherSwitch`, by reading) | no dialog (bound: `Discard unsaved scratch?`), Alpha opens | kept in storage, no longer active (row `Switch to`) |
| …then New from starter, other, from Alpha | no dialog, `New scratch from CLI report` | **scratch replaced, `notes.txt` gone**: nothing ever asked |
| Save as project → name → Save project | dialog stays, no toast (10 s) | kept, not saved |
| Export archive | unreachable: `.rf-launcher__veil` takes the click on the storage badge (`[data-storage-badge]`), `Escape` keeps the launcher open; palette item blocked `Project unavailable` | — |
| Reload | same failure, same state | kept |
| Reset | scratch row has no row menu | — |
| Terminal / editor / preview | editor and preview not mounted (`Show when={bound()}`, by reading); the terminal strip under the launcher veil | — |

Code: both Discard guards key the dirty scratch on `bound()?.context.plan`, so both skip when unbound:
`onPickStarter` (`current?.id === 'scratch'`) and `onLauncherSwitch` (`bound()?.context.plan.id === 'scratch'`),
`playground-app.tsx`; `store.dirty()` alone already means "active scratch dirty". In the dialog, `Save scratch, then
continue` would reach `confirmSave`, which returns when unbound: the dialog could only keep the data (Cancel), not
save it. A `?preset=` link replaces a dirty scratch with no failure at all: `playground/preset-deep-link-replaces-dirty-scratch`.
