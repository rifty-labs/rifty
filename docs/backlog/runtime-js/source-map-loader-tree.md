---
area: runtime-js
status: draft
title: "A map beside a module, and its source, are read from the realm's mirror, not the tree of the loader that read the module"
created: 2026-12-31
why: An embedder's `createModuleLoader(vfs)` over a tree other than the realm's mirror gets a stack of the built file, or silently one that names another tree's source
sources: [docs/public/compat/modules.md, docs/adr/runtime-js/0670-source-maps-are-node-s-own-reader-behind-the-one-stack-hook-read-by-the-first-stack-that-has-a-map.md]
code: [packages/runtime-js/src/source-maps/open.ts, packages/runtime-js/src/source-maps/index.ts, packages/runtime-js/src/source-maps/node-source-map.ts]
---

## Context

Audit F09, second case (#1631 review, finding 2; severity S4). Real `createModuleLoader` + `MemoryFsSync`, source maps on,
`/lib/b.js` with `//# sourceMappingURL=a.js.map` in the loader's tree, main `7b613412fa`:

| `/lib/a.js.map` | the frame |
|---|---|
| in the loader's tree only | `/lib/b.js:2:22`, not mapped |
| in the loader's tree, another one in the mirror | `/lib/other.ts:2:1`, the mirror's |
| in the mirror only | `/lib/other.ts:2:1`, the mirror's |

A source without `sourcesContent` is read there too: with the map and `/lib/a.ts` in both trees the message of `assert.ok(…)`
quotes the mirror's line. In the standard Worker the loader's tree is the mirror: read right.

Tried in PR #2198 and taken out (commits `8050eb05eb`, `461ab7d4f9`):

- The map alone from the loader's tree: its source still came from the mirror, so `assert.ok` quoted a foreign file where main
  said `false == true`.
- Both, the loader's read kept beside the map: the realm holds an ES module's map for good, and so the whole tree of a loader
  the embedder dropped. 20 loaders over 4 MB trees, a URL each, then GC: main 1 tree alive, the PR 20 (+73…78 MiB), maps with
  `sourcesContent` too, read or not.

Dedup 2026-12-31: `docs/backlog` for `sourceMappingURL`, `syncMirror`, `findSourceMap`, `createModuleLoader`;
`docs/process/traps.md`; `docs/adr/README.md` §Declined concepts: no match.

Owner: runtime-js (source maps). Trigger: an embedder with a loader over its own tree that needs mapped stacks, or the next
change to how long the realm keeps an ES module's map.

## Question

What ends the life of an ES module's map, so that a map may hold its loader's tree: the loader's, the module's, or a read of
map and sources at the load, which a start without stacks does not pay for today?

## Challenge

challenge: 2026-12-31 — finding capture; no premise critic (README §Challenge)
