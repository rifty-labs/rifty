---
area: runtime-js
status: draft
title: fs.watch of a directory whose first snapshot got no answer loses the edits before its first answered poll
created: 2027-01-02
why: a no-COI child's watcher can silently miss a change made at once; asking again tells it, but throws where the owner stays silent 60 s and today's watcher works late
sources: [PR #2255, PR #2366, docs/public/compat/fs.md, docs/backlog/runtime-js/reference/fs-watch-directory-base-unanswered/]
code: [packages/runtime-js/src/builtins/fs-watch.ts]
---

## Context

Linux x64, Node 24.16.0. The window: a no-COI child's `fs.watch(dir)` (also `recursive`) got an answer
to the directory's stat, then none to a read of its first snapshot (owner busy 30 s: the transport's
marked 504). The snapshot is a `readdir` of each directory and an `lstat` of each entry; one unanswered
= no base (`fs-watch.ts`, `let prev = answered(() => snapshotDir(...))`), and the first answered poll
compares with itself. An edit before it is not told; later ones are. Not
`fs-watch-directory-event-loss`: there every read is answered and the poll is late.

Where reached:
- **Node process, no browser: the shipped `fs-watch.ts` over `MemoryFsSync`** (`rifty.ts`, the 504
  thrown by the store): the first `readdir` unanswered.
- **Browser, no-COI child, a tree of 1 200 files, `recursive`** (`browser-probe-tree*`): reached, 3 of 3.
  20 directories of 60 files; the owner turned busy for 45 s at `lead` ms after the child was told to
  watch. `first` is made in the turn of `watch()`, `later` 3 s after it:

  ```
  block 45000 lead 500 {"tree":"tree-1200-500","error":null,"took":30510,"seen":["rename later"]}
  block 45000 lead 1000 {"tree":"tree-1200-1000","error":null,"took":31003,"seen":["rename later"]}
  block 45000 lead 2000 {"tree":"tree-1200-2000","error":null,"took":32004,"seen":["rename later"]}
  ```

  Node, owner blocked 1 s: `"took":26,"seen":["rename first","rename later"]`. The window grows with the
  tree; how long the first snapshot takes with an owner that answers: not measured for `fs.watch` (at
  lead 2000 it still ran; `@parcel/watcher` takes about 3 ms a file,
  `perf/no-coi-child-watch-reads-tree-per-file`).
- **Browser, no-COI child, a directory of no or one entry, owner busy before the call** (45 s): not
  reached. The first call without an answer is the target's own stat; since PR #2366 its repeat is
  answered and the snapshot too.
- **COI child** (Workbench, SAB ring): not reached — it is answered while the parent program blocks
  (probe: `took 5` ms, PR #2366). **Main process**: no transport.

Table: 792 rows (target × API × moment without an answer × edit × edit before/after the first poll;
Node 5 repeats). With PR #2366 the script prints `"silent-loss":24`: 12 edits before the first poll,
each under two moments, `reg-first` (one listing unanswered) and `reg-readdir2` (two). The shipped code
asks once, so both give the same output; they differ for `p1.diff`.

## Question

Which, for a directory whose first snapshot got no answer:
- (a) as now: the loss is silent, declared in compat `fs.watch`;
- (b) the E05 repeat (`p1.diff`: ask once more; none again = the transport's error);
- (c) the repeat, then today's late watcher (not measured).

(b) measured (script line `main → proto-p1`, `main` the tree with PR #2366): `changed 42, became as
Node 9, worse than main (was match) 9, false event (no Node repeat has it) 0, main told an event and
proto-p1 none 16`. Silent losses go 24 → 0. The 16 are all `reg-readdir2`: owner silent through both
waits for the listing (60 s); main keeps a watcher that tells the edits after its first answered poll,
the repeat throws the 504 instead. For a file (`fs.watchFile`, PR #2255) the same trade was taken.

E91, S3: the loss needs an owner busy for tens of seconds just as the child starts to watch.
Coordinator (agent, reversible) 2027-01-02: (a), this record; (c) is not opened. It was first decided on
"a browser probe does not reach the window", which was wrong: the tree of 1 200 files reached it 3 of 3
(above). For (a): (b) replaces a working late watcher with a throw ("No throw for working behavior").
Against: "No silent lie is allowed at any tier" (backlog README §Tier).

Beside it, `fs.watchFile` of a missing path whose error changes (`ENOENT`, then the parent replaced by
a file: `ENOTDIR`): Node makes a second zeroed call, rifty none (parity runner: `- call 2 0 0`), as `missing`
is one flag for every error.

## Reproduce

Repo root; five Node runs take about 10 minutes, each `rifty.ts` run as long:

```sh
R=docs/backlog/runtime-js/reference/fs-watch-directory-base-unanswered; D=$(mktemp -d)
for i in 1 2 3 4 5; do mkdir -p "$D/n$i"; node $R/node.mjs "$D/n$i" > "$D/node-r$i.jsonl"; done
node --version > "$D/node-version.txt"
npx tsx $R/rifty.ts > "$D/rifty-main.jsonl"
git apply $R/p1.diff && npx tsx $R/rifty.ts > "$D/rifty-proto-p1.jsonl"; git apply -R $R/p1.diff
node $R/table.mjs "$D" main proto-p1 | sed -n '/## Counts/,/^- dir/p'
```

Browser: copy `browser-probe-program.ts.txt` to `tests/no-coi/e91-probe-program.ts`, the two specs where
their first line says; owner blocked 45 s = 1.5 × `SYNC_FS_TIMEOUT_MS`, `-long` = 66 s,
`E91_VARIANTS=dir,recursive,file,late` by default. The no-COI probe prints Node's and rifty's output,
the COI one rifty's: `variant`, `seen`, and except for `late` `error`, `took`.

```sh
pnpm exec playwright test --config playwright.no-coi.config.ts --project=chromium tests/no-coi/e91-probe-watch-dir.spec.ts --grep no-COI
pnpm exec playwright test --config playwright.browser-unit.config.ts tests/browser-unit/e91-probe-coi.spec.ts
```

The tree: `browser-probe-tree.spec.ts.txt`, its first line says how; one `block … lead …` line a run.

Probes, not lane tests: nothing runs them in CI.
