---
area: npm-client
status: draft
title: "rifty's `npm: + <name>@<version>` lines: one for a package that a failed install did not install, and an order that changes from run to run"
created: 2027-01-02
why: a line is printed when a tarball arrives, not when the package is installed; a failed install shows `+` for what it left off the disk, and two runs of one project may print the lines in another order
sources: [docs/backlog/npm-client/reference/install-progress-lines/probe.mts, docs/backlog/npm-client/reference/install-progress-lines/main.txt]
code: [packages/npm-client/src/install-packages.ts, packages/workbench/src/glue/npm-shell-command.ts]
---

## Context

Reviews of #2284 (D14) and #2316. These lines are rifty's own (npm 11.21.3 prints `added N packages`); compat
"npm commands beside rifty's install" says the printed lines are rifty's.

`pnpm exec tsx docs/backlog/npm-client/reference/install-progress-lines/probe.mts 30`, `main` a2e57ba5bf, 2027-01-02,
Node v24.16.0, npm 11.21.3, a local registry; rifty's `npm` shell command in Node (`npm-beside-rifty.ts`, COI and no-COI
tiers, not a browser). `main.txt`.

- `dependencies: {plain, gone}`, the tarball of `gone` answers 404, `npm install`: npm exit 1, `npm error 404 …`, nothing
  installed. rifty exit 1, nothing installed, and prints `npm: + plain@1.0.0` before
  `npm: install failed: Failed to fetch tarball …/gone/-/1.0.0.tgz: 404`. First seen so in
  `tests/integration/npm-registry-settings.parity.test.ts`, row "the registry sends to another port of its host, which
  wants a key: npm sends it, rifty does not" (review of #2284, not rerun here).
- 16 dependencies, every other with 2000 files more (more than the 8 tarballs fetched at once), 30 installs from nothing
  per tier: one order in 28 of 30 with COI, the other 2 in 2 other orders; one in 26 of 30 without COI, the other 4 in
  4 other orders. The counts change from run to run: another run that day, 25 of 30 and
  17 of 30 (`main.2.txt`).

Why, read in the code: `onPackage` fires when `fetchAndUnpackToCache` resolves (`createDownloads`, `install-packages.ts`),
in the order the downloads end, before the tree is written; the shell command prints each as `npm: + …`.

Dedup: the carrier of `../playground/react-vite-starter.md` reads these lines.

## Next

Owner npm-client. Trigger: a reader (a test, a scaffolder, a user) that takes the lines for the installed set or compares
two runs' output.
