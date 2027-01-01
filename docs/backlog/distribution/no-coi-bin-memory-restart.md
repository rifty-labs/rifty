---
area: distribution
status: draft
title: Ephemeral restart loses files written by a retained bin
created: 2026-12-17
why: A successful runBin can leave readable output that disappears on same-page restart.
sources: [ADR-0377, ADR-0601]
code: [packages/workbench/src/workers/no-coi-owner-core.ts, packages/runtime-js/src/host.ts, packages/rifty/src/sandbox.ts]
---

## Context

Chromium, no-COI toolchain SDK, ephemeral storage, d0a8aa26e. No registry
or twins. Write these two files through sandbox.fs, then open /app.

- /app/node_modules/.bin/write contains `#!/usr/bin/env node` then `import('../write/main.cjs');`
- /app/node_modules/write/main.cjs contains `require('fs').writeFileSync('/app/out','written')`

`await sandbox.toolchain.runBin({cwd:'/app',binPath:'/app/node_modules/.bin/write',args:[]})`
exited 0. Reading /app/out returned `written`. After
`await sandbox.restart({preview:{src:''}})`, the read failed with ENOENT.
The report had `unflushedWrites: false`. That marker tracks public writes.

ADR-0377 covers activation and acknowledged public writes. A retained
runBin returns only exitCode, startBin only port. Neither refreshes the
host image. A retiring runBin carries a snapshot (ADR-0601), and so does the
end of a startBin server that ended by itself (B16,
`tests/no-coi/no-coi-resident-exit-files.spec.ts`).

Same loss for a server still running: Chromium, ephemeral, 9240e6397c,
5/5 runs. startBin, the server writes `/app/prog-start.txt` and, on a
request, `/app/prog-late.txt`; `await sandbox.stopResident()` returns
`{unflushedWrites: false, resident: null}`, and both reads fail with ENOENT
(`VfsError`), as for the retained runBin above after `restart()`. Files the
host wrote before and during the run stay.

Also a limit of this recovery: a restart from memory to disk after a `project.run` may give a file saved at `/workspace` or `/tmp` the time of the image's directory; its bytes stay (#1738).

## Question

Which bin effects should survive memory restart, including files created
before a resident starts listening? Revisit when defining SDK bin recovery.
