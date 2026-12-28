---
area: runtime-js
status: draft
title: A package `imports` target naming a builtin resolves to the builtin
created: 2026-12-23
why: "`import('#x')` with `\"imports\": {\"#x\": \"fs\"}` (or `{\"node\": \"path\", \"default\": \"./browser.js\"}`) is `ERR_MODULE_NOT_FOUND`; Node loads the builtin"
sources: [docs/public/compat/modules.md]
code: [packages/runtime-js/src/module-loader/resolver.ts]
---

## Context

PR #1044 review, 2026-12-23, parity runner, Node v24.16.0; same on `main`:

| | Node | rifty |
|---|---|---|
| `import('#x')`, target `fs`, `fs/promises`, `{"node":"path"}` | the builtin | `ERR_MODULE_NOT_FOUND` |
| `import.meta.resolve('#x')`, target `fs` | `node:fs` | `ERR_MODULE_NOT_FOUND` |
| `require('#x')`, `require.resolve('#x')`, target `fs` | `ERR_INVALID_URL_SCHEME` | `MODULE_NOT_FOUND` |
| the same, target `node:fs` | `ERR_INVALID_PACKAGE_TARGET` | `MODULE_NOT_FOUND` |

`resolveImportsSpecifier` hands a bare target to the `node_modules` walk without asking for a
builtin; an installed package of that name is loaded instead (Node: the builtin wins).

## Next

Owner runtime-js. Trigger: a package whose `imports` names a builtin, or the next resolver unit.
