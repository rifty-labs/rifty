---
area: runtime-js
status: draft
title: "A replaced `Module.prototype._compile` gets a file's text without its `#!` line"
created: 2026-12-28
why: the module read cuts the `#!` line before `_compile`; Node's `.js` handler hands the file's whole text over
user_story: As a developer whose tool replaces `_compile` or writes `Module.wrapper`, I want a `#!` file to reach it as Node hands it over, but today the first line is gone
sources: [docs/public/compat/modules.md]
code: [packages/runtime-js/src/module-loader/resolved-module-read.ts, packages/runtime-js/src/module-loader/module-binding.ts]
---

## Context

`moduleTexts` gives a CommonJS text without the `#!` line, and the analysis computed ahead is of that text. Node 24.16.0 cuts
nothing: V8 takes the line when the text is compiled as it is.

| `#!/usr/bin/env node\nmodule.exports = 1;` as `.js`, `.cjs` | Node 24.16.0 | rifty |
| --- | --- | --- |
| first 20 characters a replaced `_compile` gets | `#!/usr/bin/env node\n` | `\nmodule.exports = 1;` |
| `require` after a write to `Module.wrapper` or `Module.wrap` | `SyntaxError` | loads |

A `.ts` file with the line and a `.js` one with a BOM before it are the same on both.
