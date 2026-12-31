---
area: toolchain-build
status: draft
title: A parity case can still forge the runner's report or hold its exit on purpose, because the case loop shares its process with the cases
created: 2026-12-31
why: the parent counts the verdicts, so no accidental exit passes a cut run, but fd 3, `process.exit` and the exit listeners stay in the case's reach; a runner that is killed also leaves the case's real-Node process running
sources: [tools/node-parity-runner/src/README.md]
code: [tools/node-parity-runner/src/cli.ts, tools/node-parity-runner/src/run-suite.ts, tools/node-parity-runner/src/run-in-node.ts]
---

## Context

Found in review of #2173 (audit G10), 2026-12-31, Node v24.16.0, Linux, runner at `2f5574efd8`. No case in
`cases/` does this to the loop's process (grep: fd 3, `process.exit =`, loops in exit listeners; the lane ends green). `<dir>` holds `package.json` (`{"type":"module"}`), `a.case.ts` below and
`b.case.ts` = `export default { code: 'console.log(1)' };`:

```
timeout 12 node_modules/.bin/tsx tools/node-parity-runner/src/cli.ts .case.ts <dir>
```

| `a.case.ts` | Observed |
|---|---|
| ``export default { code: `process.getBuiltinModule("fs").writeSync(3, "pass\\npass\\n"); process.exit(0)` };`` | status 0, only the banner: no case compared |
| `import { spawn } from 'node:child_process'; spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 3] }).unref(); export default { code: 'console.log(1)' };` | `all cases match`, status 0 only once the descendant is gone (11 s) |
| `process.on('exit', () => { for (;;); }); export default { code: 'console.log(1)' };` | `all cases match`, then a hang (`timeout`: 124) |
| `process.exit = () => {}; setInterval(() => {}, 1000); export default { code: 'console.log(1)' };` | `all cases match`, then a hang (`timeout`: 124) |

The last two held the runner before #2173 too: it called `process.exit` in the same process.

Killed runner, same before and after #2173: a case whose real-Node side runs `for (;;);`, SIGTERM to
`cli.ts` → the runner ends, the Node process `run-in-node.ts` spawned stays alive: the 30 s kill timer
lived in the loop's process.

Dedup: no item names the runner's verdict or its fd 3 (grep `run cut short`, `verdict`, `node-parity-runner/src/cli`
over `docs/backlog`); no declined concept covers it. `parity-seeded-process-emits-no-exit` is another boundary.

## Next

Owner toolchain-build (parity runner). Trigger: a case that does one of these without meaning to, or a
change that gives default cases a process of their own.
