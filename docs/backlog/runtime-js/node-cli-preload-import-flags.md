---
area: runtime-js
status: draft
title: "`node --import <module>` loads its module before the program, an eval or a Worker"
created: 2026-07-30
why: Node imports `--import` modules (and `--experimental-loader` hooks) before the program; rifty stops at `NotImplementedError('node.option.--import')`, so `node --import tsx` does not start
user_story: As a developer who starts a program with `node --import tsx`, I want the hook module to load first as in Node, but today rifty names the option and stops.
sources: [M11, ADR-0155, docs/backlog/runtime-js/reference/node-v24.16.0-cli-eval-probe.md]
code: [packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/internal/node-option-table.ts, packages/runtime-js/src/module-loader/loader.ts]
---

## Context

The command line is read by one owner (`runtime-js/src/internal/node-command-line.ts`); `-r`,
`-C`, `--env-file`, `--check` run from the terminal, `spawn`, `fork`, a `#!` line, `NODE_OPTIONS`
and a Worker. `--import` is that table's named gap for all of them.

Probe (`reference/node-v24.16.0-cli-eval-probe.md` §Residual CLI contexts): a data-URL import
mutates the eval realm before its source runs; both spellings run before a program and stay exact
in `process.execArgv`; an empty specifier fails in ESM resolution (`ERR_MODULE_NOT_FOUND`).

## Next

With `module.register` / `registerHooks` on the real loader: proof is tsx and ts-node unmodified,
and pnpm 11.29.1's `pnpm dlx` / `pnpx`, which start every bin with `NODE_OPTIONS=--import=data:…`
(a hook that resolves by `NODE_PATH`; global virtual store).
