---
area: playground
status: draft
title: Opening a `?preset=` link replaces a dirty scratch without asking
created: 2027-01-02
why: A shared starter link opened in a tab over an edited scratch erases the edits with no Discard dialog, a project bound and healthy; severity not set yet
user_story: As a developer with unsaved edits in my scratch, I want a starter link to ask before it replaces them, but today it opens the new starter and my files are gone
sources: ["H71 probe on main 6221840470, Chromium, Playground COI: H71/h71-probe.spec.ts, H71/probe-main-log-3.txt in the fixes-3 evidence"]
code: [apps/playground/src/adapters/playground-app.tsx, packages/workbench/src/workers/playground-project-authority.ts]
---

## Context

Scratch `project-files` bound and open, `echo <marker> > notes.txt` in its terminal (chip `data-dirty=true`), then
`page.goto('/?preset=node-worker')`: no dialog, toast `New scratch from Node worker map`, Projects shows a clean
`Node worker map scratch`, `notes.txt` absent: the edits are gone.

Code: `initialize()` (`playground-app.tsx`) calls `createScratch(deepLinkStarterId, …)` directly, without the
`onPickStarter` guard; `bound()` is still unset at boot, so `createScratch`'s own same-starter check is skipped too;
the owner's `createScratch` writes the new starter's tree over `scratch` (`role: 'replace'`).

Dedup: `failed-reopen-page-actions-silent` is the same guard skipped after a failed reopen (unbound);
`create-scratch-clean-same-starter-rematerializes` is a clean same-starter reload's cost; `launch-deeplink-real-npm`
is `autorun`. No match in traps or §Declined concepts.
