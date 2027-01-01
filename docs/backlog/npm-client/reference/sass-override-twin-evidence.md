# `overrides` rules naming `sass` beside `sass-embedded` — evidence (2027-01-01, main 821a0b47a4)

Probes, not lane tests. npm 11.21.3 (vendored tarball), Node 24.16.0, one loopback registry; metadata of
`sass-embedded` 1.100.0 in its real shape: optional `sass-embedded-all-unknown` (cpu `!x64` …) and
`sass-embedded-unknown-all` (os `!linux` …), each depending on `sass`; on linux/x64 npm installs neither.

- `sass-override-twin-probe.mts` → `sass-override-twin-probe.out` (main), `sass-override-twin-probe-prototype.out`
  (with `sass-override-twin-prototype.diff` applied — a probe of the rule shape, not a fix: names hardcoded).
- `sass-override-frequency.mjs` → `sass-override-frequency.out`.
- `sass-override-edge-spec-probe.mjs` → `sass-override-edge-spec-probe.out`.
- `sass-alias-override-wild-subtrees.json`: the `sass-embedded` subtree of two public locks (W1, W2).

Tarballs are generated, no package code runs: "`require('sass')` finds" below is, for npm, `require.resolve` of
`sass/package.json` in Node, for rifty the `node_modules/sass/package.json` of its file system.

## Mechanism

`packages/npm-client/src/overrides.ts` `exemptTwins`/`exemptTwin`: wherever the project's rules name `sass`, every
rule keyed `sass-embedded` (any depth, any range) gets `sass: "*"` in place of the project's `sass`, and
`{"sass-embedded": {"sass": "*"}}` is added at the top level if that key is absent. npm's override sets are inherited by the whole
subtree, so `*` reaches the `sass` of `sass-embedded-all-unknown` / `-unknown-all` too, not only rifty's own edge.

## Forms (rifty COI = no-COI in every row)

`sass-override-twin-probe.out`, columns: lock = `sass` entries of npm's lock; host ci = host `npm ci` on rifty's
fresh lock; over = rifty `npm install` over npm's lock; ci = rifty `npm ci` on npm's lock.

| form | rules | npm lock | host ci | over | ci | prototype |
|---|---|---|---|---|---|---|
| F1 | `{"sass-embedded":{"sass":"1.99.0"}}` | `sass=1.99.0` | Missing | 0, entry dropped | EUSAGE | all ok, = npm |
| F2 | `{"sass":"1.99.0"}` | `sass=1.99.0` | Missing | 0, entry dropped | EUSAGE | all ok, = npm |
| F3 | `{"other-parent":{"sass":"1.99.0"}}` | `sass=1.99.0`, fallbacks 1.100.0 | ok | 0, kept | ok | all ok |
| F4 | F1 + `sass: 1.99.0` in deps | `sass=1.99.0` | ok | 0, kept | EUSAGE | all ok, = npm |
| F5 | F1 + `sass: ^1.90.0` in deps | `sass=1.100.0`, fallbacks 1.99.0 | Missing | 0, entries dropped | ok | all ok, = npm |
| F6 | `{"sass":"$sass"}` + `sass: 1.99.0` in deps | `sass=1.99.0` | ok | 0, kept | EUSAGE | all ok, = npm |
| F7 | `{"sass-embedded":{"sass":"$sass"}}` + same | `sass=1.99.0` | ok | 0, kept | EUSAGE | all ok, = npm |
| F8 | rule under both fallbacks (workaround) | `sass=1.99.0` | ok | 0, kept | ok | all ok |
| F8b | F2 + F8 | `sass=1.99.0` | ok | 0, kept | ok | all ok |
| F9 | F1, `sass-embedded` through a dependency | `sass=1.99.0` | Missing | 0, entry dropped | EUSAGE | all ok, = npm |
| F10 | F1 keyed `sass-embedded@1.100.0` | `sass=1.99.0` | Missing | 0, entry dropped | EUSAGE | all ok, = npm |
| F11 | F1 + another `sass` consumer | `sass=1.100.0`, fallbacks 1.99.0 | Missing | 0, entries dropped | ok | all ok, = npm |
| F12, F12b, W1, W2 | `{"sass":"npm:sass-embedded@…"}` | `sass=sass-embedded@…` | ok | exit 1 | exit 1 | fresh install exit 1 too |
| F12c, F12d | the alias under both fallbacks; in `dependencies` beside `sass-embedded`, no rules | `sass=sass-embedded@…` | no lock: fresh install exit 1 | exit 1 | exit 1 | as main |
| F12e | no rules, the alias in `dependencies` alone | `sass=sass-embedded@…` | ok | 0, kept | ok | as main |
| F0 | no rules | `sass=1.100.0` | ok | 0, kept | ok | as main |

Missing = `Missing: sass@1.99.0 from lock file`; EUSAGE = `Invalid: lock file's sass@1.99.0 does not satisfy
sass@1.100.0` (F1/F2/F9/F10) or `Missing: sass@1.100.0 from lock file` (F4/F6/F7). "kept" rows add rifty's own
twin entry `sass-embedded/node_modules/sass` (not F0, F12e), F4/F6/F7 also `sass@1.100.0` under both fallbacks. "= npm" in
the prototype column: npm's `sass` entries and what `require` finds; the twin entry stays extra except in F5/F11.
F12 rows: `backlog/npm-client/sass-alias-over-twin-name`.

Lines `differs` (rifty COI's fresh lock, none where that install fails; whole entries, `integrity` / `resolved` aside): with no rule at all (F0) the lock already differs,
by `riftyShadowRecipe` on `sass-embedded` and no `optional` on `sass` and what it alone brings; each `npm ci` accepts the other's lock.
F12e: lock entries equal, `node_modules` not (npm `sass-embedded-linux-x64`, rifty `sass-embedded-all-unknown`); the
package is not substituted, its run not measured.

What `require('sass')` finds from the project (x64 host vs rifty) differs in F0, so without any rule, and in F1, F2, F9, F10: npm
`MODULE_NOT_FOUND`, rifty `sass@1.100.0` (the twin at `node_modules/sass`); equal in the other forms up to F11, F8b included.
No form installs another version of a `sass` the project itself asks for.

## Output of the silent rewrite

rifty `npm install` over npm's lock, F1, COI and no-COI alike (`+` lines in varying order), exit 0, stderr empty:

```
npm: installing all from package.json…
npm: + chokidar@5.0.0
npm: + immutable@5.1.5
npm: + source-map-js@1.2.1
npm: + sass@1.100.0
npm: sass-embedded@1.100.0 → sass@1.100.0 (substituted from shadow registry, ADR-0051)
npm: sass-embedded@1.100.0 materialized from shadow registry (rifty.shadow-substitution.sass-embedded.v2)
npm: installed 4 package(s) in 13ms
```

No line says the lock was rewritten or that `sass@1.99.0` left it.

## Frequency (`sass-override-frequency.out`)

Taken 2027-01-01; GitHub's index and order change, a rerun may give other numbers.

- This repository: 190 `package-lock.json` / 219 `package.json`; `sass-embedded` in 1 tree; rules naming `sass` /
  `sass-embedded`: 0.
- GitHub code search: `"sass-embedded" filename:package.json` 34 368; with `"overrides"` 2 008. First 300 results in
  best-match order (not a random sample), 292 distinct (the words occur; 259 have npm `overrides`): rules naming `sass`/`sass-embedded` 9, with `sass-embedded`
  in the manifest's dependencies 5; F1 0; F2 with `sass-embedded` in dependencies 3 (`$sass` 1, the alias 2).

## Cost of a fix (not measured in depth)

- One decision point: `exemptTwin`. The prototype keeps `sass: "*"` for the edge of `sass-embedded` itself and
  moves the project's rule (its own or the one inherited from above) under `sass-embedded-all-unknown` and
  `-unknown-all`: F1–F11 then match npm as the prototype column says. The two names are hardcoded; an honest fix takes them
  from `sass-embedded`'s manifest, which `withNpmOverrides` (`project-tree.ts`, before the tree) does not have.
- Without names, an idea only, never run through rifty: `sass-override-edge-spec-probe.out` (npm alone, one fallback) — with `sass-embedded`'s own edge written
  `1.100.0 || 0.0.0-twin`, the rule `{"sass-embedded": {"sass@0.0.0-twin": "*", "sass": "1.99.0"}}` leaves that edge
  at 1.100.0 and gives `sass-embedded-all-unknown`'s `sass` 1.99.0. npm writes the edge spec into the lock entry of
  `sass-embedded`: rifty would have to keep it out of the lock it writes.
- A fix of this alone makes F12 worse: on the prototype a fresh `npm install` of F12/W1/W2 ends 1 as well
  (`sass-override-twin-probe-prototype.out`); on main it passes only because `*` also silences the alias.
