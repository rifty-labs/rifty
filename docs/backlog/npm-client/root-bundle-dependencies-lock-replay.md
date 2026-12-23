---
area: npm-client
status: draft
title: With bundleDependencies in the project's package.json, an install over npm's lock silently leaves a package out or moves its version
created: 2026-12-23
why: npm marks root-bundled packages `inBundle` in the lock too; rifty reads the mark as "came inside its owner's tarball", so a package can be missing with exit 0
user_story: As a developer whose package.json has bundleDependencies, I want npm install in rifty to give npm's tree, but today require('debug') can fail with Cannot find module 'ms' after an install that reported success
sources: [PR #1087 review round 2]
code:
  - packages/npm-client/src/installer-sources.ts
  - packages/npm-client/src/installer-walk.ts
---

## Context

Live registry, 2026-12-23, npm 11.21.3, Node 24.16.0. rifty: `install()` over a `MemoryVfs` with
npm's lock (`npm install --package-lock-only`) and no `node_modules`. The base before #1087 has the
same two reads; `npm uninstall` only adds another way in.

| package.json, over npm's lock | npm | rifty |
|---|---|---|
| A. lock of `debug@4.4.1` + `humanize-ms@1.2.1`, `bundleDependencies: ["humanize-ms"]`; then `humanize-ms` and the list are deleted, `npm install` | `debug`, `ms@2.1.3`; no `inBundle` in the lock | **silent, exit 0**: only `debug`; `ms` stays in the lock as `inBundle`. `npm ci` over that lock leaves `ms` out again, also silently |
| B. `debug: "^4.3.4"`, `bundleDependencies: ["debug"]`, lock at `debug@4.3.4`, `ms@2.1.2`; `npm install`, nothing changed | `debug@4.3.4` (`npm ci`) | **silent**: `debug@4.4.3`, `ms@2.1.3`, the lock is rewritten |
| B, `npm ci` | installs the lock | refused: `Invalid: lock file's ms@2.1.2 does not satisfy ms@^2.1.3` |

Show A (`npm uninstall` takes the same path):

```sh
echo '{"name":"app","version":"1.0.0","dependencies":{"debug":"4.4.1","humanize-ms":"1.2.1"},"bundleDependencies":["humanize-ms"]}' > package.json
npm install --package-lock-only   # npm 11.21.3
# in rifty, with these two files and no node_modules:
npm uninstall humanize-ms && node -e "require('debug')"
```

The two reads of the mark:

- `installer-sources.ts:331`: a dependency whose lock entry is `inBundle` counts as part of the
  owner's tarball and is not visited (A: `ms` of `debug`, which bundles nothing).
- `installer-walk.ts:202`: an `inBundle` entry is no pin for its request, so the package is resolved
  anew (B).

The lock tells the two apart: a copy from a tarball lies under its owner's directory; a package the
project bundles does not have to.

Dedup: `git grep -i 'inBundle\|bundleDependencies\|bundledDependencies'` over docs/backlog, traps.md,
docs/adr/README.md: no match.
