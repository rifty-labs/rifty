---
area: npm-client
status: draft
title: A package inside a tarball that lacks its own dependency takes a command for rifty's twin
created: 2027-01-01
why: an optional package whose tarball bundles a package without that one's dependency on `@rollup/wasm-node` or `sass` changes who holds `.bin/rollup` or `.bin/sass`, silently; npm never installs what is missing there
sources: [docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.mts, docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.out, docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe-main.out]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/install-tree.ts]
---

## Context

Found by the review of PR #2324 (audit item D07). npm resolves nothing more once it has unpacked a tarball: a dependency
a bundled package lacks stays missing. rifty has that dependency in `node_modules` as its twin, so the request of the
bundled package finds it, and the twin counts as asked for by somebody. npm 11.21.3, Node v24.16.0; main = 821a0b47a4:

| `in-bundle`, bundled by an optional package, needs the twin | `npm install`, then the same again: npm | main | since D07 |
|---|---|---|---|
| its tarball has the twin too (what `npm pack` makes) | `rollup`, `rollup` | the same | the same |
| it has not; the optional package fails its script | `rollup`, **none** | `@rollup/wasm-node`, twice | **none**, none |
| it has not; the optional package installs | `rollup`, `@rollup/wasm-node` | `@rollup/wasm-node`, twice | as main |
| it has not, and `dependencies` does not name `in-bundle`; fails or not | `rollup`, `rollup` | `@rollup/wasm-node`, twice | as main |

`sass-embedded` with its twin `sass` is the same, but npm has no `.bin/sass` after the first install of the second row
either, and pure Sass runs in place of the refusal `sass-embedded.cli` in the last two.

### A command lost since D07 (accepted)

The second row: `.bin/rollup` ran on main and is gone, silently: exit 0, nothing in the output. It takes all three: the
project has `rollup`, an optional package fails its install script, and that package's tarball bundles a package that needs
`@rollup/wasm-node` without bringing it. The next `npm install` does not bring the command back; npm's own next install
takes it away too. Accepted: main was not equal to npm there either (the twin, not `rollup`), and the
request of a bundled package cannot be left out without telling a dependency's bundle from the project's own
`bundleDependencies` in what decides the holder before the scripts.

### Before D07 too

The last two rows do not need a failure. Installing says nothing of the other holder.

Reproduction: `pnpm exec tsx docs/backlog/npm-client/reference/bundled-package-asks-for-a-twin/probe.mts`, `TMPDIR` set
(`probe.out`; over main `probe-main.out`). The axis is in the generated forms too: `bfull`, `bnested`, `bmissing`,
`bunlisted` of `docs/backlog/npm-client/reference/launcher-claimants`, where nothing but the
second row lost a command to D07.
