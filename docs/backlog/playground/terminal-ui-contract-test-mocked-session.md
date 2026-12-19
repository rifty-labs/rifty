---
area: playground
status: draft
title: Playground terminal UI contract test runs on a mocked ProjectSession and ProjectTerminal
created: 2026-12-18
why: AGENTS.md forbids mocking a sibling rifty package, yet the adapter's contract rows assert call counts on stubs whose promises can stay pending forever, so a row can pass while real settlement is broken
sources: [PR #928 R1 review (GPT 6.3 Astra)]
code: [apps/playground/src/adapters/playground-terminal-ui.contract.test.ts]
---

## Context

At `2c847f8d5`, `playground-terminal-ui.contract.test.ts` builds its session
from `terminalHarness()` stubs and `{ … } as unknown as ProjectSession<unknown>`
(`@riftydev/workbench` is a sibling package). PR #928 added the row
"closing a busy tab hangs its run up through ProjectTerminal.close" in the same
pattern. Its `ready` and `exited` are `new Promise(() => {})`, and it checks
`close` call counts. The same composition below the adapter runs for real in Node: a real
`createPtyClient`/`createPtyServer` + `createProjectTerminal` +
`createPreviewProjectRuntime` + `createProjectSession`. The page-API half is
the `hangupTerminal` helper in `packages/workbench/src/workers/pty-server.test.ts`,
and the session/terminal/runtime half is the inlined probe in
`docs/backlog/playground/session-close-pre-admission-run-rejects.md`.

## Question

Can every row in the file move to that real composition? Any row that cannot
names the missing seam, which by AGENTS.md is an API smell to fix.
