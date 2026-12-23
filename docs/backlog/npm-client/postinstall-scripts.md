---
area: npm-client
status: draft
title: Postinstall (lifecycle) scripts in npm-client
created: 2026-06-08
why: postinstall execution unimplemented; core-js, protobufjs, NestJS, Prisma, husky and patch-package projects cannot finish `npm install`
user_story: As a developer installing a package with a `postinstall`/`preinstall`/`install` hook, I want those lifecycle scripts to run, but today npm-client throws named `NotImplementedError('npm-client.lifecycle.<name>')` instead of silently pretending the hook ran (native-build hooks stay blocked by the spawn ceiling)
sources: [TASKS Follow-ups, docs/backlog/npm-client/reference/install-script-cases.md]
---
## Context
npm-client does not run package lifecycle scripts. Root `preinstall`/`install`/`postinstall`/`prepare` and registry tarball `preinstall`/`install`/`postinstall` throw named `NotImplementedError`s; registry tarball `prepare` metadata is ignored because published tarballs are already prepared, matching npm's install path. Named as a follow-up; deferred because most packages in scope don't require hooks, and running arbitrary install scripts in-browser is itself constrained by the no-process-spawn ceiling (a postinstall that shells out to a native build would hit the same wall as the opencode tool-ceiling).
`--ignore-scripts` (flag, environment, project `.npmrc`) installs without them since 2026-12-23. Real projects that stop here: core-js, @nestjs/swagger, prisma, protobufjs, a root `prepare: husky`.
`npm install -D jest` (30.5.2) stops here too: `jest-haste-map` requires `@parcel/watcher@2.6.0`, whose `install`
(`node scripts/build-from-source.js`) does nothing unless `npm_config_build_from_source=true`. With
`--ignore-scripts` the tree is the same as npm's run of that script leaves.

Measured 2026-12-23: `reference/install-script-cases.md`, 55 script cases, Node vs
the Workbench terminal. 37 answer as Node when run by hand. Most scripts need no
native build; the table is the acceptance list for whichever carrier runs them.
## Options / Next
Two carriers, undecided: rifty's own runner, or the original npm (it runs scripts
itself through `child_process`). Earlier note:
Parked until a verified consumer needs it. When picked up: decide which lifecycle scripts to honour and how (in-realm JS-only postinstall vs the spawn ceiling for native build steps); a native-build postinstall is fundamentally blocked (ADR-0006 native-bindings limit / spawn ceiling), so scope would be JS-only lifecycle hooks.
## Reversibility
Gated — no work until a real need appears. Likely reversible at first (a JS-only hook runner), but interacts with the process-spawn ceiling for native builds (which is a hard platform limit, not patchable).
