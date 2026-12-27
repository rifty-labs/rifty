---
area: distribution
status: draft
title: "no-COI `startBin`: a bin that closes its server in the `listen` callback is told as a foreign port"
created: 2026-12-27
why: "`startBin` rejects with `SandboxResidentPortOwnershipError` and the Worker is reported crashed, where Node's program ends with 0"
sources: ["review of ADR-0691, 2026-12-27, measured beside Node 24.16.0; as on main before it"]
code: [packages/workbench/src/workers/resident-node-entry.ts]
---

## Context

`http.createServer().listen(port, function () { this.close(); })`. `waitForLivePort` hears the port, looks again a
microtask later, and finds it gone: `resident port N is not live for the selected installed bin`. Node runs the
`'close'` and `'exit'` listeners and ends with 0. `nuxt dev` (Nuxt 4) is refused with the same words
(probe 2026-12-27; what it does with the port was not looked at).

## Next

A port its own program closed is no foreign one: go on waiting for it, or for the program's end
(`SandboxResidentExitError`, its code). RED: the program above, and one that listens again later.
