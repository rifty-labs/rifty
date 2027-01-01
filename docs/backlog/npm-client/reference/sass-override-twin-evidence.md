# `overrides` rules naming `sass` beside `sass-embedded` — evidence (2027-01-01, main 821a0b47a4)

Probes, not lane tests. npm 11.21.3 (vendored tarball), Node 24.16.0, one loopback registry; metadata of
`sass-embedded` 1.100.0 in its real shape: optional `sass-embedded-all-unknown` (cpu `!x64` …) and
`sass-embedded-unknown-all` (os `!linux` …), each depending on `sass`; on linux/x64 npm installs neither.

- `sass-override-twin-probe.mts` → `sass-override-twin-probe.out` (main), `sass-override-twin-probe-prototype.out`
  (with `sass-override-twin-prototype.diff` applied — a probe of the rule shape, not a fix: names hardcoded).
- `sass-override-twin-table.mjs` → `sass-override-twin-table.md`, from those two.
- `sass-override-frequency.mjs` → `sass-override-frequency.out`.
- `sass-override-edge-spec-probe.mjs` → `sass-override-edge-spec-probe.out`.
- `sass-alias-override-wild-subtrees.json`: the `sass-embedded` subtree of two public locks (W1, W2).

Tarballs are generated, no package code runs: "`require('sass')` finds" is, for npm, `require.resolve` of
`sass/package.json` in Node, for rifty the `node_modules/sass/package.json` of its file system.

## Mechanism

`packages/npm-client/src/overrides.ts` `exemptTwins`/`exemptTwin`: wherever the project's rules name `sass`, every
rule keyed `sass-embedded` (any depth, any range) gets `sass: "*"` in place of the project's `sass`, and
`{"sass-embedded": {"sass": "*"}}` is added at the top level if that key is absent. npm's override sets are inherited by
the whole subtree, so `*` reaches the `sass` of `sass-embedded-all-unknown` / `-unknown-all` too, not only rifty's own edge.

## Forms

`sass-override-twin-table.md`, printed by `sass-override-twin-table.mjs` from the two outputs of the probe: every form,
what each side does with the other's lock, whole-lock differences, what `require('sass')` finds, the prototype, counts.
Form numbers below are its. The alias rows: `backlog/npm-client/sass-alias-over-twin-name`.

In F12e the package is not substituted and its platform package is skipped; its run is not measured.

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
npm: installed 4 package(s) in 12ms
```

No line says the lock was rewritten or that `sass@1.99.0` left it.

## Frequency (`sass-override-frequency.out`)

Taken 2027-01-01; GitHub's index and order change, a rerun may give other numbers.

- This repository: 190 `package-lock.json` / 219 `package.json`; `sass-embedded` in 1 tree; rules naming `sass` /
  `sass-embedded`: 0.
- GitHub code search: `"sass-embedded" filename:package.json` 34 368; with `"overrides"` 2 008. First 300 results in
  best-match order (not a random sample), 292 distinct (the words occur; 259 have npm
  `overrides`): rules naming `sass`/`sass-embedded` 9, with `sass-embedded` in the manifest's dependencies 5;
  F1 0; F2 with `sass-embedded` in dependencies 3 (`$sass` 1, the alias 2).

## Cost of a fix (not measured in depth)

- One decision point: `exemptTwin`. The prototype keeps `sass: "*"` for the edge of `sass-embedded` itself and
  moves the project's rule (its own or the one inherited from above) under `sass-embedded-all-unknown` and
  `-unknown-all`: the table's prototype part. The two names are hardcoded; an honest fix takes them
  from `sass-embedded`'s manifest, which `withNpmOverrides` (`project-tree.ts`, before the tree) does not have.
- Without names, an idea only, never run through rifty: `sass-override-edge-spec-probe.out` (npm alone, one
  fallback) — with `sass-embedded`'s own edge written
  `1.100.0 || 0.0.0-twin`, the rule `{"sass-embedded": {"sass@0.0.0-twin": "*", "sass": "1.99.0"}}` leaves that edge
  at 1.100.0 and gives `sass-embedded-all-unknown`'s `sass` 1.99.0. npm writes the edge spec into the lock entry of
  `sass-embedded`: rifty would have to keep it out of the lock it writes.
- A fix of this alone makes F12 worse: on the prototype a fresh `npm install` of F12/W1/W2 ends 1 as well
  (`sass-override-twin-probe-prototype.out`); on main it passes only because `*` also silences the alias.
