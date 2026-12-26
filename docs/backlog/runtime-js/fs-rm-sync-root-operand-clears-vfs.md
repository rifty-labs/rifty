---
area: runtime-js
status: draft
title: fs.rmSync of the root spelled `/`, `/.`, `/./`, `/..` clears the VFS and returns ok
created: 2026-12-26
why: a recursive `rmSync` of the root spelled with a final `.` succeeds silently, where Node's `rmSync` of a directory spelled `d/.` empties it and throws (`rm`, `Unknown error: Invalid argument`)
sources: [PR t3/fs-rm-recursive-one-call, docs/backlog/runtime-js/reference/fs-rm-root-retry-options-node-probe.cjs, docs/backlog/runtime-js/reference/fs-rm-root-retry-options-rifty-probe.mjs]
code: [packages/runtime-js/src/builtins/fs-entry-ops.ts]
---

## Context

Main `c61a3385e7`. `fs.rmSync(p, { recursive: true })` and `fs.rmdirSync(p, { recursive: true })` send a
plain path to one store call (`removed` → `syncMirror().rmSync(entry, { recursive: true })`). `askedPath`
gives `/.`, `/./`, `/..` the entry `/`, so they take that call too, and the store's recursive
`rmSync('/')` clears the root (`MemoryBackend.rm`, `OpfsFsSync.rmSync`). A directory spelled `d/.`
(entry `…/d/.`) goes to `removeAll` instead (read from code; probed for `rmSync('/w/d/.')` only).

Probes 2026-12-26, Node v24.16.0; rifty main over `MemoryFsSync` with `/w/d/e/f`, `/w/g`
(`fs-rm-root-retry-options-rifty-probe.mjs`); Node the same tree in a fresh `mktemp -d` dir `T`
(`fs-rm-root-retry-options-node-probe.cjs`), never the real root:

| call (`recursive: true`) | Node | rifty main |
|---|---|---|
| `rmSync('T/w/d/.')`, `rmSync('T/w/d/./')`, `rmdirSync('T/w/d/.')` | `rm`, `Unknown error: Invalid argument …`; `d` emptied | `rmSync('/w/d/.')`: the same; the other two not probed |
| `rmSync('/')`, `('/.')`, `('/./')`, `('/..')`, `rmdirSync('/.')` | not probed | ok; nothing left |

## Question

What Node does on the root spellings is not probed (the real root cannot be). The `d/.` rows suggest
`/.` and `/./` empty the root and throw that `rm` error; `/` and `/..` (libstdc++ `remove_all` of the root
itself) are open. Decide with an oracle on a throwaway root (a container), not from memory.

Reach (read from code, not probed per host): in-process and the isolate host send `/` to their store. The
SDK: open — a round-1 reviewer of the PR saw its npm image refuse `/`, not re-checked here. Not the
Workbench: its namespace refuses a virtual `/` (`ProjectTerminalFsSync.rmSync` → `removable`, `EPERM`).

Owner: manager npm epic (reported from the PR above).
