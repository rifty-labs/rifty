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

### A package and npm's record deleted together

`npm install needs-sass@1.0.0` (it depends on `sass@1.100.0`), `npm install sass-embedded@1.100.0`: `.bin/sass`
passes to `sass-embedded` in both. Then the files below are deleted by hand and `npm install` runs. The owner
of `.bin/sass`, npm 11.21.3 and rifty at bcdd6175d8 (PR #1560), 2026-12-25, both on one local registry
(`sass` and its dependencies real tarballs, `needs-sass` and `sass-embedded` stand-ins with the same `bin` and dependencies):

| deleted | npm | rifty |
|---|---|---|
| `node_modules/needs-sass` | `sass-embedded` | `sass-embedded` |
| `node_modules/.package-lock.json` | `sass-embedded` | `sass-embedded` |
| both of these | `sass-embedded` | `sass` |
| `node_modules` | `sass` | `sass` |
| `package-lock.json` | `sass-embedded` | `sass-embedded` |
| `node_modules` and `package-lock.json` | `sass` | refused: `sass-embedded.version` |

A regression of #1560: before it rifty kept `sass-embedded` in the third row too. `namesAskedFor`
(`installer-bin-claims.ts`) counts the requests of a lock entry only when npm's record or the disk has the
package. With both gone nothing says `needs-sass` was installed, so `sass` passes for a stand-in nobody had asked
for, and once `needs-sass` is back the command goes to `sass`. All packages are installed as npm installs them;
only the command differs.

The last row is no part of this: `npm install sass-embedded@1.100.0` saves `^1.100.0`, and only the exact version was
admitted then. Since 2026-12-29 the range installs; the owner of the command in that row was not measured again.

## Question

`node_modules/.package-lock.json` tells the same where there is one. Is it enough in place of the lock?
The third row of the second table has no record either.
