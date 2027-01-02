---
area: npm-client
status: draft
title: "`sass` as an `npm:` alias of `sass-embedded` is not replaced: it does not run, and beside `sass-embedded` the install can be refused"
created: 2027-01-01
why: The alias installs with npm's lock but runs the real `sass-embedded` without its compiler (one silent path); beside `sass-embedded` npm ends 0 where rifty ends 1 with `NotImplementedError('npm-client.twin-name-taken')`
user_story: As a developer opening redis/RedisInsight (`"sass": "npm:sass-embedded@1.75.0"` in devDependencies) or a Hugo site that pins `sass` to `sass-embedded` in `overrides`, I want its install and its Sass to work as on my machine, but today Sass throws or the install is refused
sources: [docs/backlog/npm-client/reference/sass-alias-runtime-table.md, docs/backlog/npm-client/reference/sass-alias-runtime-table.mjs, docs/backlog/npm-client/reference/sass-alias-runtime.spec.ts, docs/backlog/npm-client/reference/sass-alias-runtime-node.mjs, docs/backlog/npm-client/reference/sass-alias-table.md, docs/backlog/npm-client/reference/sass-alias-table.mjs, docs/backlog/npm-client/reference/sass-alias-probe.mts, docs/backlog/npm-client/reference/sass-alias-prototype-a.diff, docs/backlog/npm-client/reference/sass-alias-prototype-b.diff, docs/backlog/npm-client/reference/sass-alias-frequency.out, docs/backlog/npm-client/reference/sass-override-twin-evidence.md, docs/backlog/npm-client/reference/sass-override-twin-prototype.diff, docs/backlog/npm-client/reference/sass-alias-override-wild-subtrees.json, docs/backlog/npm-client/reference/sass-override-frequency.out, docs/public/compat/sass-embedded.md, docs/public/compat/package-tooling.md, tests/integration/npm-sass-alias-twin.test.ts]
code: [packages/npm-client/src/install-tree.ts, packages/npm-client/src/install-packages.ts, packages/npm-client/src/internal/shadow/planner.ts, packages/npm-client/src/overrides.ts]
---

## Context

Finding (audit D16 probe, F12; manager's task D83, step 1 on main ef7d00636f). Probes, not lane tests; every table
below is printed by its script from the probe's output.
Rerun 2027-01-02 on main b49c186d69: the output is the same (install times and the order of the `npm: +` lines aside).

### The alias alone (F12e): installs with npm's lock, does not run

`sass-alias-runtime-table.md` (`sass-alias-runtime-node.mjs`: npm 11.21.3, Node 24.16.0; `sass-alias-runtime.spec.ts`:
rifty COI through the Workbench terminal, no-COI through `createSandbox`; real tarballs, package code runs). The
project: `{"devDependencies": {"sass": "npm:sass-embedded@<v>"}}`, as redis/RedisInsight@1a54db7b (1.75.0, npm's
`package-lock.json`). Under npm every step works; in rifty the install ends 0 with npm's lock (integrity / resolved
aside), then:

- 1.75.0, COI and no-COI: `require('sass')` throws the package's own `Embedded Dart Sass couldn't find the embedded
  compiler executable… sass-embedded-rifty-wasm32`; there is no `node_modules/.bin/sass` (exit 127), `npx sass` ends 1 with `Not implemented: shell.npx.acquire`.
- 1.100.0: `compile` throws (COI `NotImplementedError` `worker_threads.receiveMessageOnPort`, no-COI `DOMException`
  on a `SharedArrayBuffer` transfer); `compileAsync` ends the program (`spawn /usr/local/bin/node ENOENT`, exit 1). The
  CLI ends 1 with COI (`Cannot find module …/node_modules/sass/dist/lib/sass.js`) and **0 with no output without COI**:
  there `execFileSync` throws a `NotImplementedError` with neither `code` nor `status` (table row "cause"), and the
  bin of sass-embedded (1.100.0, `dist/bin/sass.js`) does `if (error.code) throw error; else process.exitCode = error.status`.

Why: rifty replaces a package only under its own name (`install-packages.ts` `recipeAt`, `install-tree.ts` `recipeOf`:
`name === packageName`), so `node_modules/sass` is the real `sass-embedded`. Declared nowhere before this item: compat
`sass-embedded.md` said "runs as a facade over `sass`", `package-tooling.md` "npm registry aliases ✅". Now
`sass-embedded.md` has the ❌ row.

### Beside `sass-embedded`: refused by name

`sass-alias-table.md` (`sass-alias-probe.mts`: generated tarballs, npm 11.21.3 against rifty, COI = no-COI checked):
npm ends 0 in every form. rifty ends 1 — on main ef7d00636f (the outputs of the table) with `npm: install failed:
shadow substitution acquisition coordinates drifted`, a `TypeError` of `planner.ts` `acquisitionFact`; now with
`NotImplementedError('npm-client.twin-name-taken')` of `install-packages.ts`, exit, lock and tree as before
(`tests/integration/npm-sass-alias-twin.test.ts`):

- alias in `overrides` (F12, F12b; W1/W2, the `sass-embedded` subtrees of opensubsonic and Interlisp,
  `sass-alias-override-wild-subtrees.json`): `npm install` over npm's lock and `npm ci` on it; a fresh install passes
  only because `overrides.ts` `exemptTwin` puts `sass: "*"` below `sass-embedded`, and then `require('sass')`
  finds rifty's pure `sass` where npm's is `MODULE_NOT_FOUND` (row "rules naming `sass`" of `package-tooling.md`). Where a
  package npm places before `sass-embedded` asks for `sass`, the alias is there first and the fresh install is refused
  too (the same test);
- alias in `dependencies` beside `sass-embedded` (F12d), alias alone while a dependency asks for `sass-embedded`
  (F12g), alias under the two fallback packages (F12c): a fresh install, and both commands over npm's lock.

Where: `install-tree.ts` `addTwins` checks the twin's place by version only
(`pinnedEntryForParent(lock, name, path)?.entry.version !== version`), and npm's Arborist takes the alias node for
`sass@<v>` as well (`@npmcli/arborist/lib/dep-valid.js` of npm 11.21.3: a `version` spec is `semver.satisfies` only, no
package name). So the twin of `sass-embedded` is never placed: where it should be, `installPackages` finds
`sass-embedded@<v>` under the name `sass`.

### Frequency

`sass-alias-frequency.out` (2027-01-01; GitHub code search, `"npm:sass-embedded" filename:package.json`: total 69, all
read — the whole index for the query, not a sample; the index is approximate and covers default branches only; a
rerun may differ): 60 distinct `package.json` in 55 repositories. The alias keyed `sass`: alone in npm's dependency
fields 38, beside `sass-embedded` there 6, in npm `overrides` 3 (all beside `sass-embedded`), in yarn `resolutions` /
`pnpm.overrides` 12 (not npm's). The 47 of npm's fields are ≈ 0.14 % of the 34 368 `package.json` holding
`sass-embedded` (`sass-override-frequency.out`). 0 in this repository.

### Cost of a fix (prototypes, not for commit)

Rows "ok on main, not ok here" and "outcome other than main" of `sass-alias-table.md`, over every form of the alias
and the rules for `sass` without it (F0–F11, controls).

- (a) `sass-alias-prototype-a.diff`, one point, `addTwins`: when the twin's place holds an alias of another package
  at the same version (the lock entry's `name`, npm's own alias mark), rifty writes a bare entry
  `<package>/node_modules/sass` and `fillBareEntries` fills it — the place Arborist itself gives the twin when the
  top-level `sass` is another version (`sass-override-twin-table.md`, F0b: `+sass-embedded/sass`). Worse than main: 0.
  **Alone, (a) turns the install refusal of F12d / F12g into the F12e state** (`require` column of the table:
  `sass-embedded@1.100.0`). With the D16 prototype (`sass-override-twin-prototype.diff`,
  `overrides-rifty-dialect-vs-npm` case 4): D16 alone is worse than main in 16 rows (F12 / F12b / W1 / W2: fresh
  install, repeated install, rifty's and the host's `npm ci` on rifty's lock), D16 + (a) in 0, and `require('sass')`
  of F12 is then npm's (`MODULE_NOT_FOUND`).
- (b) `sass-alias-prototype-b.diff`: `NotImplementedError('npm-client.twin-name-taken')` in `installPackages`
  before the attestation. Outcome other than main: 0 — only the error's type and text change, where main already
  ends 1; a fresh F12 still passes. Landed after the recipe's own checks, so
  `lightningcss-wasm` → `lightningcss` keeps `lightningcss.acquisition`; what is left is (a) and F12e.
- F12e (replacing `sass-embedded` under another name): `recipeAt` / `recipeOf`, the install path check of
  `planner.ts` `materializationFact` (it must end in `node_modules/sass-embedded`), and the bounds of ADR-0344 (the
  facade is materialized as `sass-embedded`). Not measured.

No duplicate: nothing else on this alias in `docs/backlog`, `docs/process/traps.md` or `docs/adr/README.md`
§Declined concepts (searched 2027-01-01).
