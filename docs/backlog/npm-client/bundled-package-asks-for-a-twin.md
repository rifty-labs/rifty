---
area: npm-client
status: draft
title: A package inside a tarball that lacks its own dependency takes a command for rifty's twin
created: 2027-01-01
why: a tarball that bundles a package without that one's dependency on `sass`, `@rollup/wasm-node` or `esbuild-wasm` changes who holds `.bin/sass`, `.bin/rollup` or `.bin/esbuild`, and no output says so
sources: [docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.mts, docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.out, docs/backlog/npm-client/reference/launcher-claimants/table.out]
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

`complete`: the tarball has the dependency too, as `npm pack` makes it. `incomplete`: it has not. `unnamed`: it has not,
and `dependencies` does not name the bundled package. `installs`: nothing fails; else the script that does.

Where it is `sass`, pure Sass runs in place of the refusal `sass-embedded.cli`. D07 takes the command of a twin from a failed
optional package, but not here: `.bin/rollup` would be gone where npm has it. So `sass` stays pure Sass in these forms, as
before D07 (`bmissing`, `bunlisted`: the tarballs above; `binner`: a required package bundles the one that fails; `bvia`:
the failed package needs the one that bundles; `reference/launcher-claimants/table.out`, before -> after):

```
3. pure Sass where npm has another `sass` or none: 245 -> 164
     sass/bmissing 41
     sass/bunlisted 41
     sass/binner 41
     sass/bvia 41
```

Rows: `a package bundled without what it needs, by …` in `tests/integration/npm-twin-launchers.parity.test.ts`.

To leave the requests of bundled packages out before the scripts as well gives npm's holder in more forms, but then a
script that runs `sass` meets the refusal, and 64 of the 200 generated forms of `sass` with such a tarball, which install today, fail.

Reproduction: `pnpm exec tsx docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.mts`, `TMPDIR` set.
