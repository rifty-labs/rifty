---
area: perf
status: draft
title: "While a large install downloads, a program beside it stands for up to half a second"
created: 2026-12-24
why: the owner calculates npm's tree in one stretch and unpacks tarballs on the thread that answers every program's file calls and HTTP, so a large project's install still stops them now and then
sources: [docs/adr/npm-client/0309-one-package-tree-authority-for-install-tree-lifecycle.md]
code: [packages/npm-client/src/installer.ts, packages/npm-client/src/unpacker.ts]
---

## Context

- `install-lets-writes-pass` gives the thread up while the tree is placed and saved; the download part has no such points.
- Measured there (Chromium, 893 packages, OPFS, a program that writes and asks its own HTTP server every 50 ms, machine
  under load 60–75 on 8 cores), longest of five installs: a write 0.41–0.57 s, an HTTP answer 0.69–0.95 s.
- Owner's CPU profile of one such install, the longest stretches of the download: 465 ms while unpacking
  (`extractPackageTarGz`), 319 ms of it garbage collection; 443 ms of npm's tree (`resolveInstallTree`,
  `commit`, `satisfiedBy`); 430 ms reading packuments (`getPackument`).
- On Node the install is another process: nobody else stands.

## Question

Off the owner's thread (a worker), or points where it is given up inside npm's calculation: which, once a user meets it?
Accepted as it is on 2026-12-24.
