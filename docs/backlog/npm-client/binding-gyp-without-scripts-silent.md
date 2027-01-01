---
area: npm-client
status: draft
title: A `file:` directory with a `binding.gyp` and no scripts is installed without a word that nothing was built
created: 2027-01-01
why: npm runs `node-gyp rebuild` for it; rifty ends well, the build is not there and nothing says so
sources: [docs/backlog/npm-client/reference/optional-directory-script-without-host/probe.mts, docs/backlog/npm-client/reference/optional-directory-script-without-host/main.txt, docs/public/compat/package-tooling.md, PR #2327]
code: [packages/npm-client/src/install-scripts.ts, packages/npm-client/src/install-packages.ts]
---

## Context

S4. Found in the review of PR #2327. Run: `main` d6488c5f3f, Node v24.16.0, Linux x64, npm 11.21.3, a local registry:
`pnpm exec tsx docs/backlog/npm-client/reference/optional-directory-script-without-host/probe.mts gyp`, output in
`main.txt`. The package has a `binding.gyp` and no `scripts`; the build fails in npm too, the file names no target.

| The package | npm | rifty, terminal | rifty, nobody runs scripts |
|---|---|---|---|
| a `file:` directory, required | runs `node-gyp rebuild`, exit 1 | exit 0, there, no word | resolves, there, no build, no word |
| a `file:` directory, optional | runs it, exit 0, gone | exit 0, there, no word | the same |
| of the registry, required | runs it, exit 1 | exit 127, says it builds a native addon | rejects `npm-client.lifecycle.install` |
| of the registry, optional | runs it, exit 0, gone | exit 0, gone, no word | gone, a warning names it |
| of a registry whose metadata says nothing of a script, required | runs it, exit 1 | exit 127, says it builds a native addon | resolves, there, no build, no word |
| the same, optional | runs it, exit 0, gone | exit 0, gone, no word | resolves, there, no build, no word |

The npm registry serves `gypfile: true` and `scripts.install` `node-gyp rebuild` for such a package: 13 looked at, 13 so
(`npm view` in `main.txt`). No registry with metadata that says nothing was looked for.

Why: `linkedScripts` reads the `scripts` of a directory alone, where `scriptedPackages` looks for a `binding.gyp` in a
tarball too. Where nobody runs scripts, `refusal()` goes by the metadata and does not look in the tarball.

There is no compiler in rifty, so the addon cannot be built. The gap is the silence: the install has to say it, as
the terminal does for a required package of the registry. Loading the package was not part of the probe.

Dedup: `bundled-install-scripts-without-a-host.md` is about packages inside another's tarball. Nothing on this in
`docs/process/traps.md` or `docs/adr/README.md` §Declined concepts (searched: binding.gyp, node-gyp).

## Next

Owner npm-client. Trigger: a real package of this form, or work on `linkedScripts` or `refusal()`.
