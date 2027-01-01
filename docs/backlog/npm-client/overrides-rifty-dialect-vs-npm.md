---
area: npm-client
status: draft
title: Where rifty's override escape-hatch dialect collides with npm (non-`latest` dist-tags, `@scope/pkg`, `EOVERRIDE`), which reading wins?
created: 2026-09-24
why: ADR-0451 keeps bare words as replacement package names and applies overrides to root direct dependencies; npm reads the same manifests as a dist-tag / directory, or refuses with `EOVERRIDE` — an npm-authored manifest installs something else in rifty
sources: [docs/adr/npm-client/0451-user-override-values-follow-npm-version-and-range-reading.md, docs/backlog/npm-client/reference/overrides-bare-version-spec-evidence.md, docs/backlog/npm-client/reference/overrides-bare-version-spec-probe-output.json, docs/public/compat/package-tooling.md, docs/public/compat/incompatible-packages.md, docs/backlog/npm-client/reference/sass-override-twin-evidence.md, docs/backlog/npm-client/reference/sass-override-twin-probe.mts, docs/backlog/npm-client/reference/sass-override-twin-table.md, docs/backlog/npm-client/reference/sass-override-frequency.mjs]
code: [packages/npm-client/src/overrides.ts, packages/npm-client/src/installer-request.ts]
---

## Question

Should an override value npm reads differently from rifty's escape hatch
follow npm (and the escape hatch move to another spelling), stay rifty's
dialect (documented divergence), or become a named loud gap? Cases:

1. dist-tag other than `latest` — `{"ms": "beta"}`: npm installs
   `3.0.0-beta.2` (evidence probe row `tag-beta`); rifty reads a
   replacement package named `beta`.
2. `@scope/pkg` — npm-package-arg 13.0.2 reads a directory
   (`npa.resolve('ms', '@scope/pkg')` → `directory`, probe 2026-09-24);
   rifty a scoped replacement package.
3. root direct dependency — `{"ms": "2.0.0"}` with `dependencies.ms
   ^2.1.0`: npm exits 1 `EOVERRIDE` "Override for ms@^2.1.0 conflicts with
   direct dependency" (row `direct-dep-conflict`); rifty applies it. npm's
   accepted form `$ms` works, and `{"ms": {".": "2.0.0"}}` is refused as in npm.
4. the name of rifty's twin — `{"sass": "1.99.0"}` beside `sass-embedded`, nested
   `{"sass-embedded": {"sass": "1.99.0"}}` alike (audit D16): rifty exempts the twin (its version is the
   replaced package's), and with it the `sass` of `sass-embedded-all-unknown` and `-unknown-all`. Measured against
   npm 11.21.3 on 12 forms (`reference/sass-override-twin-table.md`, counts printed there): in 6 the host's `npm ci` refuses
   rifty's lock (`Missing: sass@1.99.0 from lock file`) and rifty's `npm install` over npm's lock drops npm's
   `sass@1.99.0`, ending 0 without a word; in 7 rifty's `npm ci` refuses npm's lock (`EUSAGE`); workaround (F8):
   the rule under the two fallback packages. Seen in 0 of 219 manifests here and, of 292 public `package.json`
   holding the words `sass-embedded` and `overrides` (first 300 by best match, not a random sample; 2027-01-01),
   F1 0, top-level `sass` 3 (1 `$sass`, 2 the alias of `backlog/npm-client/sass-alias-over-twin-name`). Not a
   dialect choice: a defect, cost of a fix not measured — the decision point is `exemptTwin`, but the names below
   `sass-embedded` come from its manifest, which `withNpmOverrides` lacks (an edge spec of rifty's own is an
   untested idea; evidence §Cost). On the prototype the alias gets worse (fresh install then fails too).
   `esbuild-wasm`, `@rollup/wasm-node`, `bcryptjs` and `lightningcss-wasm` have no such second edge.
5. `npm uninstall zdep` where a rule says `$zdep`: npm keeps the tree it had, and its own `npm ci` then
   refuses that lock; rifty gives at once the tree npm's next `npm install` makes (PR #2013 review).

## Context

REV-12 discoveries of `npm-client/reference/overrides-bare-version-spec-evidence.md`
(vitest-run-in-browser item 1), recorded as ADR-0451 §Divergences and
compat ⚠️ `package-tooling.md` "`package.json#overrides` rifty
spellings". ADR-0451 killed "every bare word a dist-tag" because it breaks
ADR-0051's self-map and the `incompatible-packages.md` escape hatch
(`{"better-sqlite3": "sql.js"}`); that trade-off is the decision here.
The goal's scenario manifest has no direct `vite` dependency, so its I7
precondition does not hit case 3.

## Next

Owner npm-client; a user-visible dialect choice — settle at refine with
the user (RDY-6), not by an agent. Trigger: an npm-authored manifest using
one of the three shapes, or a request to retire the escape-hatch spelling.
