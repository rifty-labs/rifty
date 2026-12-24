---
area: runtime-js
status: draft
title: "A package.json that is not JSON is read as an absent one"
created: 2026-12-24
why: Node refuses to load a file whose nearest package.json does not parse (`ERR_INVALID_PACKAGE_CONFIG`, exit 1); rifty's loader takes it as `{}` and runs the program
sources: [PR-1040]
code: [packages/runtime-js/src/module-loader/resolver.ts]
---

## Context

Found by the review of PR #1040 (2026-12-24), outside its boundary (the shared resolver; `node --check`
refuses there). Node v24.16.0 beside a `package.json` holding `{`: `node x.js` and `node x.ts` →
`Error: Invalid package config <dir>/package.json.`, exit 1; `x.cjs` and `x.mjs` run. rifty: `cachedParse`
returns null on a parse error and `findPackageScope` answers `{}` (code read, 2026-12-24; the program runs
as a typeless `.js`). Node reads the outermost members only: it refuses `[]`, `{"type":5}` and `{"name":5}`
too, and takes `{"scripts":{"a":"b",},"type":"module"}` as a module package; `check-syntax.ts` (`packageType`)
does, but refuses a malformed scalar member (`{"a":tru}`) and misses `{"exports":{,}}`. Owner: runtime-js
module loader; trigger: a user request or the next change of the package scope lookup.
