---
area: vfs
status: draft
title: A sync call of OpfsFsSync out of stack leaves its tree in memory torn, and a batch that a flush starts there is lost silently
created: 2027-01-02
why: "a program that catches a `RangeError` and goes on loses files later, with the stack free and no error: a directory with a file in it passes for empty and a `rename` over it deletes the saved file, a removed tree stays on the disk, and a batch that the program's own `flush()` started near the end is neither saved nor named"
sources: [PR-2313, PR-2332, docs/adr/vfs/0358-bounded-per-path-parallel-opfs-write-through-drain-with-ancestor-fencing-and-stamp-barrier.md]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-index-entry.ts, packages/vfs/src/opfs-drain-scheduler.ts]
---

## Context

Audit E82. Two faults that the stop of the drain hid, told apart in `opfs-drain-enqueue-out-of-stack-never-settles.md`, "One line tried": the tree torn (its
seed 102) and the batch that a barrier starts (its seeds 350, 648 and 782; `stall-masks-damage.mjs why`). Both are on `main` without an op whose promise got no executor.

Cause. `OpfsFsSync` keeps one tree in several maps (`index`, `children` of each entry, `content`, `times`) and changes them one after another: a `RangeError` in
between leaves them apart. And the drain works on the stack of the program's call: a batch that a barrier starts there may find room neither for its capture nor for
the record of its failure. `MemoryFsSync` has one tree of nodes: by the same
scan each call that threw left it as before the call or as after it, but for `cp -r`, part of the copy made.

Not repeated here: `opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md` (the same tearing, by a deep tree instead of a deep caller),
`opfs-sync-rm-root-leaves-listed-orphans.md` (torn with the stack free). No match in `docs/process/traps.md` nor in ADR §Declined concepts (`grep -rliE "attachChild|linkChild|RangeError|out of stack"`).

Node v24.16.0, linux x64, 2027-01-01 and -02, the disk a stub; `$S` = `node --no-warnings --experimental-transform-types docs/backlog/vfs/reference/opfs-stack-end`,
`TREE=<a checkout>`; output: `reference/opfs-stack-end/measured-2027-01-02-tree.txt`. Counts move with the size of a frame, those of cold code most: compare two trees by
the same script only.

### The tree torn

`$S/tree-scan.mjs <replica|files|memory> <warm|cold>`: 19 operations (`files`, `memory`: 18), each at 61 heights × 17 one-slot steps on code that ran, or at 699 heights on cold
code, its `RangeError` caught; the maps of the store compared; then one of six follow-ups with the stack free, `flush()`, and the disk as a reopen has it.

| | trials | threw | tree torn | of the calls that threw, silent after `flush()`: lost / stays on the disk / a saved file erased |
|---|---|---|---|---|
| replica, code that ran | 118 218 | 41 774 | 2 068 | 2 705 / 641 / 12 |
| per-file, code that ran | 111 996 | 37 855 | 1 655 | 1 808 / 484 / 0 |
| replica, cold | 79 686 | 60 485 | 48 | 30 / 0 / 0 |
| per-file, cold | 74 793 | 55 234 | 18 | 0 / 0 / 0 |

Silent counts the change of the call itself too, lost from a whole tree (the E07 item). Per-file, cold: 107 cases of 108; one process ended without output, three runs of that
case alone did not. Per-file, code that ran: `flush() does not answer 3931`, not in the silent.

Replica, code that ran, the follow-up "nothing", of 1 037 trials each:

| the call | a path in the index that its directory does not list |
|---|---|
| `write`, `mkdir`, `mkdir -p`, `copyFile`, `symlink`, `cp -r` | 44, 2, 49, 27, 16, 60 |
| `write`, `mkdir` in an empty directory | 8, 48 |
| `rename` of a file, over a file | 11, 11 |
| `rm` of a file, `rm -r` | 2, 85; in 62 of the 85 also a name listed that is not in the index |
| overwrite, a range write, `rename` of a directory, `chmod`, `utimes` | 0 |
| `rename` of a directory over an empty one | 0; in other processes 3, 14, 21 |

`copyFile` 13 times more, `write` in an empty directory 19: only bytes and times of no entry. `partial`, neither as before the call nor as after it: `rmroot` 59, `cptree` 155.

One process a count, and they differ: `write broken by process: 24 21 21 74 21 75` (the output, "broken by process", another run).

A saved file erased, 12 of 1 037: `write('/e/x')` near the end throws; the program writes it again and that is saved; `rename` of an empty directory over `/e`
returns, `/e` lists nothing; `/e/x` is off the disk, still in memory, and `flush()` says 0 failures.

Row: `packages/vfs/src/opfs-sync-stack-end-tree.fault.test.ts`, `it.fails` with this item as its ceiling.

### A check of the stack before the change: measured, not taken

`stack-reserve-prototype.diff`: before a change, and before a barrier starts a batch (`hurry()`), a recursion takes more stack than they need. By bytes, 33 arguments a frame.
`cp -r` calls itself: `cptree 1246 0 139`, `{"partial":139} {"reserve.ts:4":139}`.

| torn / silent: lost / stays / erased | `main` | prototype, heights about its own bound (`FROM`, `TO`) |
|---|---|---|
| replica, code that ran (760..880) | 2 068 / 2 705 / 641 / 12 | 0 / 0 / 0 / 0, of 116 112 that threw |
| per-file, code that ran (760..880) | 1 655 / 1 808 / 484 / 0 | 0 / 0 / 0 / 0, of 108 573 |
| replica, cold (650..1000) | 48 / 30 / 0 / 0 | 0 / 0 / 0 / 0, of 16 599 |
| per-file, cold (650..1000) | 18 / 0 / 0 / 0 | 0 / 0 / 0 / 0, of 15 973 |

The two entries apart (`node --no-warnings …/programs-by-tree.mjs <probe|stand> <main> <tree>…`; "calls only", "barriers only": the other `reserve()` taken out), in
programs: silent / the last `flush()` does not answer:

| | `main` | calls only | barriers only | both |
|---|---|---|---|---|
| 900 programs of `stall-masks-damage.mjs` | 218 / 416 | 28 / 9 | 197 / 412 | 0 / 0 |
| 720 of `disk-programs.mjs` with `flush()`, `fence()`, `hold()` near the end | 105 / 150 | 0 / 0 | 80 / 126 | 0 / 0 |
| 720 of it without | 102 / 97 | 0 / 0 | 102 / 97 | 0 / 0 |

In `disk-programs.mjs` no call is higher than 573 frames, under the bound: a change that is checked is refused, and its zeros say no more.

Why not taken: it trades a silent loss for the refusal of calls that work.

- Calls that return on `main` and throw a `RangeError` with it: 15 381 of 25 848 (in 899 programs of 900), 11 092 of 13 023 (644 of 720), 13 362 of 13 362 (664 of 720).
  The programs are made to live there; the share says nothing of ordinary ones. The bound: about 820 short frames.
- So 1 127 of the 1 440 programs (`BASE=<main> TREE=<prototype> $S/disk-programs.mjs`) lack on the disk content that `main` has saved: what threw was not applied. In none of them is a
  change lost that `flush()` does not name.
- The cost of a call with the stack free, the replica, ten runs of each in turn, each the least of five rounds, median (`$S/write-cost.mjs`):
  overwrite of a file 1.5 → 4.1 µs, `chmod` to the mode it has 0.2 → 2.4 µs, a new file and its `rm` 10.0 → 15.7 µs;
  another series, load 19-24: 3.1 → 7.4, 0.3 → 3.9, 14.5 → 22.3.
- It does not close a deep tree: a chain of 1 000 directories, `rmSync` 900 to 2 600 frames above the end (`$S/deep-tree.mjs`): `RangeError`, `readdir('/')` empty, all of it
  in the index, as on `main`. `removeSubtree` recurses; no fixed reserve is enough.

## For the design

The root is the design, not a line: one tree in several maps, and the drain on the caller's stack. Acceptance of whatever closes it:

1. The scan, on both layouts, cold and code that ran: 19 operations × six follow-ups × the heights, over the bound of the tree under test, in each case some calls that throw and some that return
   (a window that misses the bound gives zeros for nothing): torn 0, silent 0, `flush() does not answer` 0.
2. The 900 programs of `stall-masks-damage.mjs` beside the 1 440 of `disk-programs.mjs`: silent 0, and no call that returns on `main` throws, but for the size of a frame. A property that held in the
   1 440 failed in the 900.
3. `rmSync` of a deep tree: whole before or after.

An idea, not prototyped: a change notes what it is about to do and clears the note when done; the next call, with stack, finds the note and finishes or undoes it.

Not measured: Chromium; the programs on the per-file layout or on code that ran; a `flush()` or `fence()` near the end of the stack on the per-file layout (`hurry()` returns before the check there).
