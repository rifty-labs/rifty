---
area: runtime-js
status: draft
title: "Without COI the refusal of `execFileSync` has no `code` and no `status`, so a launcher that reads them ends 0 with no output"
created: 2027-01-02
why: "the `sass-embedded` CLI does nothing and reports success; a script or CI step that runs it goes on as if it had compiled"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process.ts]
---

## Context

No-COI SDK sandbox (`createSandbox({ toolchain })`), Chromium 148, `main` 3bf532dad0, 3 runs, the same each time, 2027-01-02.
`child_process.execFileSync` of a `node` program throws `NotImplementedError` (`feature` `child_process.execFileSync`) with neither
`code` nor `status`. A native binary's launcher does:

```js
try { execFileSync(bin, args, { stdio: 'inherit' }); } catch (e) { if (e.code) throw e; process.exitCode = e.status; }
```

| `project.run(…)`, after `npm install` of `{"devDependencies":{"sass":"npm:sass-embedded@1.100.0"}}` | Node v24.16.0 | main |
|---|---|---|
| `node node_modules/sass/dist/bin/sass.js --version; echo rc=$?` | | `rc=0`, nothing else |
| `node_modules/.bin/sass in.scss; echo rc=$?` | | `rc=0`, nothing else |
| the launcher above over `execFileSync(process.execPath, ['missing.js'], { stdio: 'inherit' })` | its child's `Cannot find module`, `rc=1` | `rc=0`, nothing else |
| the same, `catch (e) { console.log('caught', e.code, e.status) }` | `caught undefined 1` | `caught undefined undefined` |

Node's column: one run, the same machine. The sass rows are rifty's alone. Probe: [probe.spec.ts](reference/no-coi-sync-child-refusal-has-no-status/probe.spec.ts)
(a `tests/no-coi/` spec, run there).

## Question

What does the refusal carry so that such a launcher stays loud, without passing for an error of Node's.
