---
area: playground
status: draft
title: Source Control and the editor show a repository not read now as one read — clean while opening, the last snapshot after a failed refresh, no change bar
created: 2027-01-02
why: The page draws an empty or old SCM snapshot with the words of a fresh read (`Working tree clean`, `No commits`, the old rows, no gutter mark), so the user takes it as the state of the disk
user_story: As a developer with the Git tab open, I want the panel to say when it has not read the repository, but today it says `Working tree clean` while the project opens and keeps an old list beside `Source control refresh failed`.
sources: [review of #2353 (H60, fix manager 2, 2027-01-02), probe on its head c5e4c042fb]
code: [apps/playground/src/components/ScmPanel.tsx, apps/playground/src/adapters/playground-app.tsx, apps/playground/src/components/editor-host-core.ts, apps/playground/src/adapters/playground-project-view.ts]
---

## Context

Out of #2353's scope, found in its review; same code on main `bbd24cd9be`. #2353 made only a
refused *first* read say `Git status unavailable` / `History unavailable`: `unread()` is
`degraded && no changes && no history` (`ScmPanel.tsx:144`). Three states stay drawn as a read:

- **Git tab restored while the project opens** (read from code, not run). The view comes from
  localStorage (`layout-store.ts` `view`, `useLayout.ts:24,30`); the panel renders whenever
  `layout.view() === 'scm'` (`playground-app.tsx:1567,1590`). The page snapshot starts empty
  (`:190`, reset to empty on unbind `:513`) and is filled only by `tools.scm.subscribe` (`:583`),
  after every file is admitted (`:579`). Meanwhile SCM is not degraded → `Working tree clean`,
  `No commits` (`ScmPanel.tsx:154,261`) for every project, healthy ones too. How long: not measured.
- **A refresh that failed after a good read.** The panel keeps the last read (deliberate:
  `ScmPanel.tsx:135`; unit row `ScmPanel.test.tsx:71` "a failed refresh keeps the last read" pins
  `Working tree clean` under degraded). Browser probe on #2353's c5e4c042fb (Chromium, project-files
  starter, Git tab open): `echo edited >> README.md`, then `echo '[broken' >> .git/config` → banner
  `Source control refresh failed · Retry scm`, panel unchanged: `M README.md` with `Stage` /
  `Discard`, history `Initial commit`. Nothing marks the list as old; edits after the failure do not
  appear, and a last read that was clean still says `Working tree clean` (by code + the unit row).
- **Editor change bar with nothing read.** The gutter takes the file's status code from the page
  snapshot (`playground-app.tsx:349`, `editor-host-core.ts:243,276`): no code and no edit in this
  session → no bar. With a local edit, `readPlaygroundGitOriginalText` finds no change row and
  returns the working-copy file as `HEAD` (`playground-project-view.ts:158`). So a file edited
  and saved before the reload shows no change, though it differs from HEAD. (File-tree badges are
  simply absent; the tab has no counter.)

No data loss seen: Commit stays disabled without staged rows. Not checked: what `Stage` /
`Discard` on an old row do once the disk has moved on.

## Question

One notion of "this snapshot is a current read" for panel, gutter and badges (e.g. the snapshot
carries whether it was read and whether the last refresh failed) vs per-view guesses. Changing the
"keeps the last read" wording changes the `ScmPanel.test.tsx:71` row — a behaviour decision, not a
test edit. Dedup: searched `Working tree clean`, `refresh failed`, `Retry scm`, `gutter`,
`stale`, `last read` in `docs/backlog/`, traps, §Declined; #2353's records are on the reopen,
not on these views.
