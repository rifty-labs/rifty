---
area: runtime-js
status: draft
title: The module loader does not import in Vitest 4's jsdom environment
created: 2026-12-24
why: an embedder whose own tests run in Vitest 4 with `environment: 'jsdom'` gets a TypeError from `import '@riftydev/runtime-js/loader'`, before any call
user_story: As an embedder, I want to import rifty's loader in my Vitest 4 jsdom tests, but today the import throws
sources: [https://github.com/rifty-labs/rifty/pull/1384]
code: [packages/io/src/abort-signal-patch.ts]
---

## Context

Review of PR #1384, 2026-12-24. The built packages installed in a project, Node on Linux, jsdom 26.1.0:

| Vitest | environment | import of the loader |
|---|---|---|
| 3.2.7 | jsdom | works |
| 4.0.15 | node | works |
| 4.0.15 | jsdom | `TypeError: Cannot convert undefined or null to object` |

Same before and after #1384. Stack: `streamEventKeys` → `nativeKeys` (`abort-signal-patch.ts`): the
probe reads the symbols of the options that Node's own `{signal}` cleanup passes to the signal's
`addEventListener`; here the call brings no options. Which of the environment's globals differs from
Vitest 3's is not measured. jsdom 27.0 under Vitest 4 fails too.

## Question

Which realm does the probe meet there (whose `EventTarget`, whose `AbortSignal`), and what should it
bind when the host's cleanup is not Node's?

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
