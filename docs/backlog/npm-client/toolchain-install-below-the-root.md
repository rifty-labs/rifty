---
area: npm-client
status: draft
title: No-COI `toolchain.install` below the root of a project does not find the project
created: 2027-01-02
why: npm looks for the project above the directory it is started in and installs there; `toolchain.install` asks for a package.json in `cwd` itself and rejects with ENOENT
sources: [docs/backlog/npm-client/reference/toolchain-install-below-the-root/probe.no-coi.spec.ts, docs/backlog/npm-client/reference/toolchain-install-below-the-root/main.txt, tests/integration/npm-settings-table.parity.test.ts, docs/public/compat/package-tooling.md, PR #2359]
code: [packages/workbench/src/workers/no-coi-owner-core.ts, packages/workbench/src/workers/no-coi-toolchain-install.ts]
---

## Context

Found in the review of PR #2359, which does not change it. The call: `sandbox.toolchain.install({ cwd, registryUrl })` of a
sandbox without COI, `cwd` a directory of the project that has no package.json. Loud; nothing is installed.

`<ref>/probe.no-coi.spec.ts` (`<ref>` = `docs/backlog/npm-client/reference/toolchain-install-below-the-root`; how to run it is
in the file), output `<ref>/main.txt`: `main` 3b44a6bb6e, Chromium, npm 11.21.3. The project asks for `plain`:

| Started in | npm | no-COI `toolchain.install` |
|---|---|---|
| `<project>` | exit 0, `plain` in `<project>` | resolves, `plain` in `<project>` |
| `<project>/src` | exit 0, `plain` in `<project>` | rejects with `ENOENT: <project>/src/package.json`, `plain` in no directory |

`installManifest` (`no-coi-owner-core.ts`) reads `<cwd>/package.json` before the installer runs.
The rows of `npm-settings-table.parity.test.ts` started in such a directory are for this reason not of `toolchain.install`;
`npm install` typed in the terminal and by a program passes them.
