---
area: runtime-js
status: draft
title: Async fs.rm of `d/..` leaves the parent's entries after `d`, where Node empties the parent
created: 2026-12-26
why: a recursive remove spelled through `..` removes less than Node does
sources: [PR t3/fs-rm-recursive-one-call, issue 1715, tools/node-parity-runner/cases/fs/rm-recursive-forms.case.ts]
code: [packages/runtime-js/src/builtins/fs-entry-ops.ts]
---

## Context

Linux x64, Node 24.16.0 vs rifty main `2729c3fb5f`. Parity runner, `fs/rm-recursive-forms` with the
`d/..` operand kept for the async forms (the case leaves it out for them). The cell holds `L@d X@nope d/{e/,g,sub/f1} f sub/`,
cwd is the cell:

```
- rm recursive "d/.." => ok :: ./
+ rm recursive "d/.." => ok :: ./ ./f=F ./sub/
```

The same holds for `force`, `maxRetries`, `promises.rm`, callback `rmdir` and `promises.rmdir` with
`recursive`. Node's async `rimraf` (lib/internal/fs/rimraf.js) works on a directory's entries
concurrently. The single-step entries (`d/../f`, `d/../L`) finish while `d`, not empty, still takes
rounds to go. Rifty's `rimraf` (`fs-entry-ops.ts`) takes them one after another, in sorted readdir
order (`L X d f sub`): once `d/../d` is removed, `d/../f` and `d/../sub` are `ENOENT` and are skipped. The sync
forms match Node.

Repro: put `'d/..'` back in the async rows of `rm-recursive-forms.case.ts` (drop its `filter`), then
`pnpm test:parity rm-recursive-forms`. Every path stays inside the case's temp cwd.

## Node's own answer races: operands ending in `..` (issue 1715)

Node's async `rimraf` joins each entry to the operand unnormalized (`Buffer.concat`): `d/sub/..` →
`d/sub/../e`, `d/sub/../g`, `d/sub/../sub`. Once `d/sub/../sub` is gone, so is the `d/sub` its siblings'
paths climb out of: a sibling not yet removed is `ENOENT`, counted as gone, and stays. Which one varies.
`sub/../d` climbs out of `sub`, outside the tree: no race. Sync forms: no race.

Probe `reference/fs-rm-async-dotdot-node-probe.cjs`, Node 24.16.0, 2000 fresh cells per row, each in its own
fresh dir (3 levels below it). `sub/../d` (async) and every sync row: 2000/2000 one answer. Every async row of
`d/..` and `d/sub/..` is one class: rows with 0 flips here flip in a longer run (30000 cells per row, 2 levels
down as in the case: each of the 20 rows ≥ 2 answers).

| form, options | `d/..` (Node) | `d/sub/..` (Node) |
|---|---|---|
| `rm` recursive | 2000 `./` | 2000 majority |
| `rm` force | 2000 `./` | 1998 majority, 2 `+d/e/` |
| `rm` retries | 1994 `./`, 2 `X`, 2 `f`, 2 `sub/` | 1999 majority, 1 `+d/g` |
| `promises.rm` recursive | 1997 `./`, 2 `sub/`, 1 `X` | 2000 majority |
| `promises.rm` force | 2000 `./` | 1998 majority, 1 `+d/e/`, 1 `+d/g` |
| `promises.rm` retries | 1998 `./`, 1 `sub/`, 1 `X` | 1995 majority, 4 `+d/g`, 1 `+d/e/` |
| `rmdir` recursive | 1999 `./`, 1 `L` | 2000 majority |
| `rmdir` retries | 1999 `./`, 1 `L` | 1998 majority, 1 `+d/g`, 1 `+d/e/` |
| `promises.rmdir` recursive | 1996 `./`, 2 `X`, 1 `f`, 1 `L` | 2000 majority |
| `promises.rmdir` retries | 1999 `./`, 1 `f` | 2000 majority |
| **total** | 19982 `./`, 18 one entry left | 19988 majority, 12 one entry of `d` left |

`d/..` minority: one entry kept; in the 300000-cell run, twice two (`L@d X@nope`, `X@nope f=F`). `d/sub/..`
majority: `./ ./L@d ./X@nope ./d/ ./f=F ./sub/` (`d` empty); minority: `d/e/`, `d/g` or both kept too. Every
result `ok`.

The case runs the sync forms only for an operand ending in `..`, and every form on `d/sub/..` with `sub` alone in
`d` (no sibling: no race; its async rows keep `removedAtOnce`'s `climbs` guard proven). Case's Node side, 2000
runs each, fresh dir each: before, 16 runs differ from the rest (each one async `d/sub/..` row); after,
2000/2000 byte-identical.

Rifty today, deterministic:

- `d/sub/..`, all 10 async rows: Node's majority (`d` empty).
- `d/..`, all 10 async rows: `./ ./f=F ./sub/` — **never Node's** in 300000 runs (30000 per row): Node keeps
  nothing, rarely one entry, twice two, never `f` with `sub`. A real difference (above), not the race; open.

Owner: manager npm epic (reported from the PR above).
