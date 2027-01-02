---
area: npm-client
status: draft
title: A package bundled in another's tarball takes a command for rifty's twin
created: 2027-01-01
why: a bundled package that asks for `sass`, `@rollup/wasm-node` or `esbuild-wasm`, which its tarball does not bring, can change who holds `.bin/sass`, `.bin/rollup` or `.bin/esbuild`, and no output says so
sources: [docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.mts, docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.out, docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/peer.mts, docs/backlog/npm-client/reference/launcher-claimants/table.out]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/install-tree.ts]
---

## Context

Found by the review of PR #2324 (audit item D07). In the install that unpacks such a tarball npm does not add the missing
dependency. rifty has it in `node_modules` as its twin: the request of the bundled package leads there, and the twin counts
as asked for. What `probe.mts` prints, the same over 821a0b47a4 (before D07) and after:

```
node v24.16.0
.bin/<command> after `npm install`, and after the same again
sass-complete-installs         npm sass-embedded, sass-embedded   rifty sass-embedded, sass-embedded
sass-complete-preinstall       npm sass-embedded, sass-embedded   rifty sass-embedded, sass-embedded
sass-complete-postinstall      npm sass-embedded, sass-embedded   rifty sass-embedded, sass-embedded
sass-incomplete-installs       npm sass-embedded, sass            rifty sass, sass
sass-incomplete-preinstall     npm none, none                     rifty sass, sass
sass-incomplete-postinstall    npm none, none                     rifty sass, sass
sass-unnamed-installs          npm sass-embedded, sass-embedded   rifty sass, sass
sass-unnamed-preinstall        npm sass-embedded, sass-embedded   rifty sass, sass
sass-unnamed-postinstall       npm sass-embedded, sass-embedded   rifty sass, sass
rollup-complete-installs       npm rollup, rollup                 rifty rollup, rollup
rollup-complete-preinstall     npm rollup, rollup                 rifty rollup, rollup
rollup-complete-postinstall    npm rollup, rollup                 rifty rollup, rollup
rollup-incomplete-installs     npm rollup, @rollup/wasm-node      rifty @rollup/wasm-node, @rollup/wasm-node
rollup-incomplete-preinstall   npm rollup, none                   rifty @rollup/wasm-node, @rollup/wasm-node
rollup-incomplete-postinstall  npm rollup, none                   rifty @rollup/wasm-node, @rollup/wasm-node
rollup-unnamed-installs        npm rollup, rollup                 rifty @rollup/wasm-node, @rollup/wasm-node
rollup-unnamed-preinstall      npm rollup, rollup                 rifty @rollup/wasm-node, @rollup/wasm-node
rollup-unnamed-postinstall     npm rollup, rollup                 rifty @rollup/wasm-node, @rollup/wasm-node
```

`complete`: the tarball has the dependency too. `incomplete`: it has not. `unnamed`: it has not,
and `dependencies` does not name the bundled package. `installs`: nothing fails; else the script that does.

Where it is `sass`, pure Sass runs in place of the refusal `sass-embedded.cli`.

### A tarball in order: the bundled package has the twin as a peer

`npm pack` leaves a peer of a bundled package out (npm 11.21.3, `--dry-run`: `in-bundle` and its dependency are listed, its
peer is not). `peer.mts` prints (`peer-main.out`: over 821a0b47a4):

```
node v24.16.0
needs                    npm none, none      rifty none, none
needs-and-peer           npm none, none      rifty @rollup/wasm-node, @rollup/wasm-node
needs-and-optional-peer  npm none, none      rifty @rollup/wasm-node, @rollup/wasm-node
needs + optional-peer    npm none, none      rifty @rollup/wasm-node, @rollup/wasm-node
optional-peer            npm rollup, rollup  rifty rollup, rollup
```

### All forms

`reference/launcher-claimants/table.out`, before D07 -> after:

```
3. pure Sass where npm has another `sass` or none: 305 -> 224
     sass/bmissing 41
     sass/bunlisted 41
     sass/binner 41
     sass/bvia 41
     sass/bpeer 30
     sass/bpeeropt 30
```

`bmissing`, `bunlisted`: the tarballs of `probe.mts`; `binner`: a required package bundles the one that fails; `bvia`: the
failed package needs the one that bundles; `bpeer`, `bpeeropt`: the peer above.

D07 leaves the launcher where a package bundled in another's tarball asked for the twin. Another condition, to take it away
if at least one of those who asked was an ordinary package (not bundled, not an optional peer), was measured on a
temporary commit and is not in (`reference/bundled-package-asks-for-a-twin/left-twin-by-ordinary-asker.diff`). Over the same
forms, before D07 -> with it:

```
forms 3850, in each every step; rifty at the base -> at the tree
1. the install fails or a package is gone, not at the base: 0
   equal to npm at the base and not at the tree: 0
   npm and the base have the command, the tree does not: 0
2. not as npm: who holds the command at the end 1548 -> 1182; exit 130 -> 130; what a script finds 204 -> 204
3. pure Sass where npm has another `sass` or none: 305 -> 83
     sass/bmissing 14
     sass/bunlisted 41
     sass/binner 14
     sass/bvia 14
```

To leave the requests of bundled packages out before the scripts as well gives npm's holder in more forms, but then a
script that runs `sass` meets the refusal, and 64 of the 200 generated forms of `sass` in `bmissing`, `bunlisted`, `binner`
and `bvia`, which install today, fail.

Rows: `a package bundled without what it needs, by …` in `tests/integration/npm-twin-launchers.parity.test.ts`.

Reproduction: `pnpm exec tsx docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.mts` (and `peer.mts`),
`TMPDIR` set.
