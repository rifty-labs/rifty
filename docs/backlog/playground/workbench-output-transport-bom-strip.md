---
area: playground
status: draft
title: Workbench npm scripts lose guest bytes before the outer shell captures them
created: 2026-11-17
why: the supervised dev server decodes each chunk and the nested shell forwards display text, corrupting output redirected by npm run
sources: [ADR-0198, docs/backlog/playground/dev-server-stderr-on-shell-stdout.md, tests/browser-unit/foreground-output.spec.ts]
code: [packages/workbench/src/workers/owner-child-dev-server.ts, packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/glue/run-nested-shell-command.ts, packages/shell/src/shell.ts]
---

## Context

Direct foreground `node` and bins now write bytes to the shell. The PTY client
keeps a leading BOM in display frames. Two npm paths remain.

- Supervised `npm run dev` for the configured Node server. In
  `owner-child-dev-server.ts`, `decodeChunk` uses a default TextDecoder per
  chunk. Probe with Node v24.16.0, `new TextDecoder().decode(Buffer.from(hex, 'hex'))`
  for `efbbbf78`, `e282`, `ac` gives `x`, `�`, `�`. Dev server not run.
  Both streams share one log sink wired to ctx.stdout. Forwarding bytes to
  that sink can join a stdout prefix to a stderr continuation. See
  `playground/dev-server-stderr-on-shell-stdout` for both merge sites.
- Other scripts. `runNestedShellCommand` passes the nested Shell's `onChunk`
  text to the outer writer. Chromium probe after the foreground fix, same
  node-cli plan as `foreground-output.spec.ts` with `"scripts":{"probe":"node leaf.js"}`.
  `npm run probe > result` exits 0, file ends in `ef bf bd`. Node v24.16.0,
  npm 11.21.3, same command with `leaf.js` writing `require('node:fs').writeSync(1,Buffer.from([255]))`
  ends in `ff`. Compare payload after the different npm banners.
  Shell background jobs currently report through `onChunk` alone.

Fault `corrupt-input` in the owner's byte-to-text conversion. Worker delivery
is ordered. Dedup searched backlog, traps and ADR declined concepts for
runNestedShellCommand, npm script bytes, shell onChunk and dev-server output.

## Next

Owner playground. Trigger when a developer redirects or pipes npm script
output. Check split and interleaved dev-server streams, a leading BOM and
non-UTF-8 bytes through the outer shell, and background job output.
