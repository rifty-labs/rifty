---
area: npm-client
status: draft
title: Ordinary compatible root reuse versus newer nested dependency
created: 2026-10-13
why: a newer nested icon version changed the frozen build workload although the explicitly pinned root version satisfies the transitive request
sources: [docs/backlog/distribution/reference/pr-341-ci-harness-repair-proof.json.gz]
code: [packages/npm-client/src/installer.ts, packages/npm-client/src/linker.ts]
---

## Context

PR341 actual child-fs program:root @gravity-ui/icons2.22.0,uikit7.48.1,
Vite7.3.6. Fresh Node24.16/npm11 install reuses rooticons2.22.0; current
COI/no-COI install instead retains root2.22.0 plus uikit-nested2.22.1.
Both Rifty installed-version maps match; their build outputs are byteequal,
but both transform2980 modules instead of earlier2180. Fresh native build
transforms2195. Actual locks/commands/output retained in the source artifact.
An ordinary visible npm override forces rootversion throughout this test's
workload; bothRifty return2180 and retain all original byte-parity assertions.
This fixes the test input; general resolver placement is not repaired.

Deprecated versions widen the case (PR #1166 review, 2026-12-23, npm 11.21.3): root pins the deprecated
`pkg@1.1.0`, a dependency asks `pkg@*`, 1.0.0 is healthy. npm keeps the one 1.1.0; rifty nests 1.0.0.
Likewise `npm install user pkg`, `user` asking `^1.1.0`: npm one 1.1.0, rifty 1.0.0 plus a nested 1.1.0.
With `user` asking the tag `latest`, npm keeps one 1.0.0, rifty nests 1.1.0 beside it.
The everyday form is a prerelease in the project: `pkg@1.1.0-rc.1` with `latest` 1.0.0, a dependency on
`pkg@*`. npm keeps one 1.1.0-rc.1; rifty nests 1.0.0, so a React release candidate runs beside a second React.

Order decides too when nothing answers `pkg@*` afresh (prereleases only, no usable `latest`): rifty then
takes the root copy it has placed so far, walking depth-first; npm queues by depth and path. Root `a`, `b`:

| graph | npm | rifty |
|---|---|---|
| `a > c > pkg@*`, `b > pkg@1.1.0-rc.1` | one rc.1 | refuses |
| `a > c > pkg@1.1.0-rc.1`, `b > pkg@*` | ETARGET | installs rc.1 |
| `a > pkg@*`, `b > pkg@1.1.0-rc.1`, `b` listed first | ETARGET | installs rc.1 (listed second: refuses) |

A root alias under the name (`pkg` = `npm:other@3.0.0`, a dependency on `pkg@*`): npm keeps `other`; rifty
reads the root version as one of `pkg`: refuses, or nests the real `pkg` when the numbers coincide.

Dedup:existing npm-11-peer-placement-authority owns four peer graphs; this
observed ordinary compatible-root case has no peer premise. No same draft or
declined concept found in npm-client backlog/ADR index. Not an obligation of
the completed evaluation goal or CI harness repair.

## Question

What npm11 traversal/placement authority should ordinary compatible-root reuse
follow, including nested resolution and lock replay? The actual observed case
is evidence; no generalized algorithm or coordination mechanism prescribed.
Owner:npm-client maintainer. Trigger:next ordinary-placement parity pickup or
before claiming identical native/Rifty installed graphs for these inputs.
