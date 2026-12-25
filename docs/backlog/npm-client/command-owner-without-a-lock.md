---
area: npm-client
status: draft
title: Without a lock a shared command stays with the replaced package
created: 2026-12-25
why: `package-lock.json` deleted, then `npm install sass` beside an installed `sass-embedded`: npm gives `.bin/sass` to the added `sass`, rifty leaves it with `sass-embedded`
sources: [rifty-labs/rifty PR #1560 review]
code: [packages/npm-client/src/installer-bin-claims.ts]
---

## Context

`npm install sass-embedded@1.100.0`, `package-lock.json` deleted or kept, `npm install sass@1.100.0`; the owner of
`.bin/sass`, npm 11.21.3 and rifty, 2026-12-25:

| `package-lock.json` | npm | rifty |
|---|---|---|
| kept | `sass` | `sass` |
| deleted | `sass` | `sass-embedded` |

`sass` is on disk already as the substitute, and only the old lock tells `settlePackageBins` that nobody had
asked for it. The other order (`sass` first, then `sass-embedded`) equals npm's with and without the lock. The
review of PR #1560 saw the same for esbuild-wasm and @rollup/wasm-node, also before that PR; not run again.

## Question

`node_modules/.package-lock.json` tells the same where there is one. Is it enough in place of the lock?
