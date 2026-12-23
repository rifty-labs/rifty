---
area: runtime-js
status: draft
title: Bare Node CLI interactive REPL
created: 2026-07-30
why: Node opens an interactive REPL for a bare `node` attached to a TTY, while Rifty refuses by name.
user_story: As a terminal user, I want a bare `node` command to open Node's interactive REPL, but today Rifty throws `NotImplementedError('workbench.node.repl')`.
sources: [M11, ADR-0155, docs/backlog/runtime-js/reference/node-v24.16.0-cli-eval-probe.md]
code: [packages/runtime-js/src/node-cli-invocation.ts, packages/workbench/src/workers/workbench-project-runtime.ts, packages/runtime-js/src/repl/console.ts, packages/runtime-js/src/repl/inspect.ts, packages/runtime-js/src/builtins/misc-stubs.ts]
---

## Context

Node v24.16.0 with a TTY prints its versioned welcome, accepts expressions
under the `> ` prompt, preserves session state, and exits on `.exit`. Piped
stdin is a different stdin-script mode. The reproducible PTY command and exact
normalized transcript live in
`reference/node-v24.16.0-cli-eval-probe.md` §Residual CLI contexts.

Rifty runs the program on a stdin that is not a terminal. With a terminal as
stdin, `node`, `node -` and `node -p` (Node opens the REPL for each) throw
`NotImplementedError('workbench.node.repl')`, from `spawn`
`child_process.spawn.node-repl`, and start no child.

No matching title, `code:` owner, epic child, or bare Node CLI REPL item was
found on 2026-07-30. The PTY transcript supplies the user-action path. A
faithful contract must pin TTY versus piped-stdin selection, prompt/output
ordering, persistent bindings, dot commands, interrupts, EOF, errors, and
physical-child teardown. This draft chooses no REPL or terminal mechanism; no
coordination mechanism is proposed.
