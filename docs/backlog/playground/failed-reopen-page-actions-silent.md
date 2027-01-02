---
area: playground
status: draft
title: After a failed reopen, the scratch cannot be exported and the launcher cannot be closed
created: 2027-01-02
why: With no bound project the launcher stays over the page and export needs a bound project, so a scratch that cannot open cannot be exported
user_story: As a developer whose scratch project fails to reopen, I want to download a copy of it, but today export is unavailable and the launcher cannot be dismissed.
sources: [docs/backlog/playground/reference/h60-failed-reopen-evidence.md, H60 (fix manager 2, 2027-01-02), H71 (fix manager 3, 2027-01-02), review of #2353]
code: [apps/playground/src/adapters/playground-app.tsx, apps/playground/src/components/ProjectsTab.tsx]
---

## Context

Observed 2027-01-02 on main `ed02364895` and `6221840470`, Chromium, Playground with COI: a scratch
edited and made unopenable (a `.git/config` line git refuses; `rm .git/HEAD`; both open since H60 and
H61, `echo 'ref: HEAD' > .git/HEAD` still does not), reload → launcher, scratch `ACTIVE` and dirty,
toast `Project reopen failed`. Evidence:
`reference/h60-failed-reopen-evidence.md`. `bound()` is then `undefined`. Then:

- Export: the footer/Browser details `Export archive` cannot be reached — `.rf-launcher__veil`
  intercepts the click on the storage badge; the palette item is blocked `Project unavailable`
  (`archiveBlock` needs `bound()`); the scratch row has no row menu (`ProjectsTab.tsx`). (A closed
  saved project's row menu shows a separate declared gap: "Direct export of a closed project is
  unavailable…", `soon`.)
- Row menu of a saved project that is active but failed to open (review of #2353, read from code on
  main `bbd24cd9be`, not run): `Export archive` is disabled with the wrong reason — subtitle `Stop
  the server in Terminal`, title `Stop the separate server in Terminal before exporting.`
  (`ProjectsTab.tsx:268-282`). The page passes only `archiveBlocked={exportBlocked()}`
  (`playground-app.tsx:1809`), a boolean; the reason `archiveBlock` returns first here, `Project
  unavailable` (`:1135`), is dropped, and `ownerBlocked` (`projectAdmissionBlocked()`) is false once
  the owner is ready.
- `Escape` leaves the launcher open, no close button: `closeLauncher` needs `bound() !== undefined`.

The Discard guard covers this state (`leaveScratch`), and the unopenable scratch can be saved
(`Save as project`, `Save scratch, then continue`) — the way to keep a copy today, except when it
fails to open because a release changed its starter's files: the owner refuses that save too
(`scratchSaveMismatch`), so that scratch can be neither saved nor exported, only kept or discarded.

H60 makes the `.git/config` case open; the page behaviour stays for any project that fails to
open (e.g. `starter-initial-commit-git-refusal-keeps-project-closed.md`). Dedup: no item on page
actions without a bound project or on closed-project export (searched `Save as project`,
`Discard`, `onPickStarter`, `confirmSave`, `export` in `docs/backlog/`, traps, §Declined).
