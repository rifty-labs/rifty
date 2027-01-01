# D18, the attempt of PR #2325, kept aside

Three heads, each worse than `main` in a shape nobody had generated: dbda8060ff (a package placed over a copy in the tarball is
written over its old files), eaf1ae9125 (a needed package the lock names without `inBundle` goes), 846d9e2413 (a package placed on
its own that the lock calls `inBundle`: written through the user's link, `r3-blocker.mts`).

The probes, their outputs and every variant of `installed-tree-cleanup.ts` are in `probes.patch`. On this commit:
`git rm -q docs/backlog/npm-client/reference/d18-attempt/README.md && git apply docs/backlog/npm-client/reference/d18-attempt/probes.patch`.
