---
area: npm-client
status: draft
title: The alias `sass` → `npm:sass-embedded@…` beside `sass-embedded` can end rifty's `npm install` / `npm ci` with a raw TypeError
created: 2027-01-01
why: Two public projects commit exactly this; over npm's lock of their `sass-embedded` subtree npm ends 0, rifty 1 with `shadow substitution acquisition coordinates drifted` — neither npm's behavior nor a declared NotImplementedError
user_story: As a developer opening a Hugo site that pins `sass` to `sass-embedded` in `overrides`, I want `npm install` / `npm ci` over its committed lock to work as on my machine, but today both end 1 with an internal error
sources: [docs/backlog/npm-client/reference/sass-override-twin-evidence.md, docs/backlog/npm-client/reference/sass-override-twin-probe.mts, docs/backlog/npm-client/reference/sass-override-twin-probe.out, docs/backlog/npm-client/reference/sass-override-twin-probe-prototype.out, docs/backlog/npm-client/reference/sass-alias-override-wild-subtrees.json, docs/backlog/npm-client/reference/sass-override-frequency.out, docs/public/compat/package-tooling.md]
code: [packages/npm-client/src/internal/shadow/planner.ts, packages/npm-client/src/overrides.ts]
---

## Context

Finding (audit D16 probe, F12; manager's task D83). The form: `sass-embedded` in `devDependencies` (or
`dependencies`) and `"overrides": {"sass": "npm:sass-embedded@<same version>"}`. npm 11.21.3 applies the alias to
the `sass` edge of `sass-embedded-all-unknown` and `sass-embedded-unknown-all` (optional fallbacks; on linux/x64
neither installs): its lock has `node_modules/sass` = `sass-embedded@<version>`, its `npm ci` ends 0,
`require('sass')` from the project is `MODULE_NOT_FOUND` (read from `sass/package.json`; tarballs are generated, no
package code runs).

rifty on main 821a0b47a4, COI and no-COI alike (`reference/sass-override-twin-probe.out`, rows F12, F12b, W1, W2):

- `npm install` over npm's lock and `npm ci` on it: exit 1, lock untouched, no `node_modules/sass`, output ending
  `npm: install failed: shadow substitution acquisition coordinates drifted`. A `TypeError` of
  `packages/npm-client/src/internal/shadow/planner.ts` (`acquisitionFact`): the twin of `sass-embedded` is looked
  for at `node_modules/sass`, where the alias of `sass-embedded` itself lies.
- fresh `npm install` (no lock): exit 0, the host's `npm ci` accepts the lock, but its `node_modules/sass` is pure
  `sass@<version>` (rifty's twin) where npm's is the alias, and `require('sass')` finds it where npm finds nothing.

Not only `overrides`, and not only npm's lock (rows F12c–F12e): with the alias under both fallbacks, or in
`dependencies` beside `sass-embedded` with no rules at all, a fresh `npm install` ends 1 with the same message (npm:
0). The alias in `dependencies` alone ends 0 with npm's
lock entries, but the package is not substituted and its `sass-embedded-linux-x64` is skipped; whether it compiles is
not measured.

W1/W2 are the `sass-embedded` subtrees of the committed locks of `opensubsonic/opensubsonic.github.io@916f080486`
(1.106.1) and `Interlisp/Interlisp.github.io@b7bafd6bb5` (1.105.0) (`reference/sass-alias-override-wild-subtrees.json`):
only the two fallbacks depend on `sass` there; same outcomes as the synthetic F12.

No duplicate: nothing on this alias in `docs/backlog`, `docs/process/traps.md` or `docs/adr/README.md` §Declined concepts
(searched 2027-01-01).

Frequency (`reference/sass-override-frequency.out`): 2 of 292 public `package.json` holding the words
`sass-embedded` and `overrides` (first 300 code-search results in best-match order, not a random sample; 2027-01-01, a
rerun may differ); `"npm:sass-embedded"` appears
in 69 `package.json` on GitHub, in any field; 0 in this repository.

As Fidelity has it: either the install works as npm's (lock and tree), or the gap is a `NotImplementedError` with
its compat ❌; a raw `TypeError` is neither. Today compat `package-tooling.md` (row "`package.json#overrides` rules
naming `sass` beside `sass-embedded`") records the ⚠️.

Link with `overrides-rifty-dialect-vs-npm` case 4 (audit D16): on main a fresh install passes only because
`exemptTwin` replaces the alias with `sass: "*"` below `sass-embedded`. With the rules kept as npm's
(`reference/sass-override-twin-prototype.diff`), a fresh install of F12/W1/W2 ends 1 too
(`reference/sass-override-twin-probe-prototype.out`): a fix of case 4 without this one makes this form worse.
