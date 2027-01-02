---
area: runtime-js
status: draft
title: fs.watch of a directory whose first listing got no answer loses the edits before its first poll
created: 2027-01-02
why: a no-COI child's watcher can miss a change made at once, silently; the E05 repeat would trade that for a throw
sources: [PR #2255, docs/public/compat/fs.md, docs/backlog/runtime-js/reference/fs-watch-directory-base-unanswered/]
code: [packages/runtime-js/src/builtins/fs-watch.ts]
---

## Context

Linux x64, Node 24.16.0. The window: a no-COI child's `fs.watch(dir)` (also `recursive`) got an answer
to the directory's stat, then none to its first listing (owner busy 30 s: the transport's marked
504). The listing is the base every poll compares with (`fs-watch.ts`, `let prev = answered(() =>
snapshotDir(...))`); without it the first answered poll compares with itself. An edit before it is
not told; later ones are.

Where reached:
- **vitest on the shipped `fs-watch.ts` + `MemoryFsSync`** (rifty.ts below): any moment.
- **Browser, no-COI child, owner blocked at the call** (`tests/no-coi/no-coi-watchfile-first-stat.spec.ts`
  shape, 45 s): not reached. The first call without an answer is the target's own stat, before any
  listing: since the fix of the recursive row in the same PR its repeat is answered and the listing
  too. The window needs the owner to turn busy between two sync calls of one `watch()`; no probe pins
  that moment.
- **COI child** (Workbench, SAB ring): never — it is answered while the parent program blocks
  (probe: `took 5` ms). **Main process**: no transport.

Table: 792 rows (target × API × moment without an answer × edit × edit before/after the first poll;
Node 5 repeats). After the PR that fixed the recursive row and `watchFile`, the script prints
`silent-loss: 24`: 12 rows `reg-first` (this window, edit before the first poll) and 12
`reg-readdir2` (stat answered, the next two listings not).

## Question

The E05 repeat for the directory (`reference/.../p1.diff`: ask the listing once more; none again =
the transport's error) gives (script line `main → proto-p1`, `main` the tree with that fix):
`changed 42, became as Node 9, worse than main (was match) 9, false event (no Node repeat has it) 0,
main told an event and proto-p1 none 16`. The 16 are all `reg-readdir2`: owner busy ≥ 60 s between the stat and the listing; main keeps
a watcher that tells the edits after its first answered poll, the repeat throws the 504 instead.

For a file (`fs.watchFile`, E05, PR #2255; compat `fs.md` row `fs.watchFile`: "none again throws the
transport error `statSync` throws") the same trade was taken. Coordinator 2027-01-02: not for the
directory now — gain and cost both sit in a window a browser probe does not reach, and replacing a
working late watcher with a throw breaks "No throw for working behavior". Who reaches the window in a
browser decides with these numbers.

Reproduce (repo root; `reference/fs-watch-directory-base-unanswered/` = `$R`, any empty dir `$D`):

```sh
for i in 1 2 3 4 5; do mkdir -p "$D/n$i"; node $R/node.mjs "$D/n$i" > "$D/node-r$i.jsonl"; done
node --version > "$D/node-version.txt"
npx tsx $R/rifty.ts > "$D/rifty-main.jsonl"
git apply $R/p1.diff && npx tsx $R/rifty.ts > "$D/rifty-proto-p1.jsonl"; git apply -R $R/p1.diff
node $R/table.mjs "$D" main proto-p1 | sed -n '/## Counts/,/^- dir/p'
```

Browser (copy the three `browser-probe-*.txt` where their first line says; owner blocked 45 s =
1.5 × `SYNC_FS_TIMEOUT_MS`, `E91_VARIANTS=dir,recursive,file,late` by default, `-long` = 66 s; each
prints Node's and rifty's output: `variant`, `seen`, `error`, `took`):

```sh
pnpm exec playwright test --config playwright.no-coi.config.ts --project=chromium tests/no-coi/e91-probe-watch-dir.spec.ts --grep no-COI
pnpm exec playwright test --config playwright.browser-unit.config.ts tests/browser-unit/e91-probe-coi.spec.ts
```

Probes, not lane tests: nothing runs them in CI.
