---
area: npm-client
status: draft
title: A package its owner's tarball carries without naming it in `bundleDependencies` stays at the tarball's version after a second `npm install` with nothing on top, while the lock has the registry's
created: 2027-01-02
why: exit 0; with nothing on top `require` from the owner gets another version than the lock names, and npm's second install puts the lock's version there
sources: [docs/backlog/npm-client/reference/undeclared-copy-in-owner-tarball/probe.mts, docs/backlog/npm-client/reference/undeclared-copy-in-owner-tarball/main.txt, docs/backlog/npm-client/reference/undeclared-copy-in-owner-tarball/821a0b47a4.txt, docs/backlog/npm-client/reference/undeclared-copy-in-owner-tarball/survey.mjs]
code: [packages/npm-client/src/install-packages.ts]
---

## Context

Audit follow-up D86 (review of #2329), S4. `owner` needs `leaf ^1.0.0`; its tarball has `node_modules/leaf` 1.0.0 and
does not name it in `bundleDependencies`; the registry has leaf 1.0.0, 1.1.0, 2.0.0. The lock of npm and of rifty: leaf
1.1.0, no `inBundle`; exit 0. With nothing on top rifty's second `npm install`
prints `npm: + leaf@1.1.0 (cached)` (`lines.mts`, `lines.txt`, the shell command in Node).

`pnpm exec tsx docs/backlog/npm-client/reference/undeclared-copy-in-owner-tarball/probe.mts 5`, `main` a2e57ba5bf,
2027-01-02, Node v24.16.0, npm 11.21.3, a local registry: `main.txt`. npm five times; rifty once by each path: its `npm`
shell command in Node (`npm-beside-rifty.ts`, COI and no-COI tiers, not a browser) and `install()` (the API, no script
host; the two installs, no `npm ci`). Each tree is written to disk and `require('owner')` is asked of real Node. Rifty is
the same on all three paths.

| Above `owner` | Command | npm | rifty |
|---|---|---|---|
| nothing | 1st `npm install`, `npm ci` | leaf 1.0.0 | leaf 1.0.0 |
| nothing | 2nd `npm install` | leaf 1.1.0, as the lock | leaf 1.0.0, the lock 1.1.0 |
| `leaf@2.0.0` | each | not constant, see below | leaf 1.1.0, as the lock |

With `leaf@2.0.0` above, npm's result depends on the size of the tarballs: leaf 1.0.0, but where the registry's leaf
1.1.0 has 400 files, its code with the tarball's `package.json` (1.0.0) in all five installs of `main.txt`,
and on 2027-01-01 (`821a0b47a4.txt`, same probe, `main` 821a0b47a4) `1 npm install` and `2 npm install` `4x`, with
`code 1.1.0, manifest 1.1.0` `1x`, `3 npm ci` `5x`. Why (two archives unpacked into one directory at once) is inferred
from the mixed files; npm's code not read.

Frequency, `node survey.mjs <empty dir> $(cat survey.specs)` (`survey.out`, 11 tarballs of registry.npmjs.org, 1328
nested packages): 8 not named but needed by the owner (7 of byterover-cli@3.16.1, `@opentelemetry/core` of
@salesforce/cli@2.162.7), each reached from a named bundled package, so `inBundle` by npm's rule (derived by the script,
not installed): the form itself 0. The sample is biased: it was chosen by a non-empty `bundleDependencies`, so an owner that
names nothing is not in it.

Dedup (grep `bundleDependencies`, `inBundle`, `not named` over `docs/backlog`, `docs/process/traps.md`,
`docs/adr/README.md`): `bundled-install-scripts-without-a-host.md` has the form, "in the tarball, not named in
`bundleDependencies`", for install scripts; `edited-bundled-package-erased.md` in a row of its attempts.

## Next

Owner npm-client. Trigger: a real package of this form.
