---
area: runtime-js
status: draft
title: "`require` searches a module's edited `module.paths` as Node does"
created: 2026-12-20
why: "unpatched, rifty's `require` resolves from the module's file and silently ignores edits of `module.paths` (Node searches the edited array)"
sources: [PR-954-cross-review-round-1, docs/public/compat/modules.md]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/module-binding.ts]
---

## Context

Node v24.16.0, 2026-12-20: `<S>/app/main.js` runs
`module.paths.unshift('<S>/other/node_modules'); require('pkg')` with `pkg` in both
`<S>/app/node_modules` and `<S>/other/node_modules` → `'other'`.
Rifty (PR #954 head, Codex/Antigravity review probes, not re-run here): `'app'` — `makeRequire`'s
direct path resolves from the file; same on main (silent, pre-existing). Through
`module.require`/`_resolveFilename`, or once a `Module` hook is patched, the request reaches the
`module._resolveFilename.paths` gap instead (loud, `module-binding.ts` `sameLookup`).
Users: app-module-path edits parents' `paths`; global CLIs push dirs.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
