---
area: npm-client
status: draft
title: "`npm install`, `npm ci` and `npm uninstall` started by a program install in the project, output and exit code as npm's"
created: 2026-12-23
why: scaffolders and tools start npm themselves (`create-next-app`, `create-astro`, `npx` of a generator); rifty refuses it with `npm.install.from-program`, so the project they made has no node_modules
user_story: As a developer running `npx create-next-app`, I want the project it leaves to run, but today its own `npm install` step fails and I have to type the install myself
sources: [docs/adr/distribution/0643-rifty-npm-first-the-original-npm-answers-the-rest.md]
code: [packages/workbench/src/workers/npm-process-run.ts]
---

## Context

`npm` in a guest is a `node` process that asks `glue/npm-route.ts` who answers (ADR-0643). Scripts run
in that process. An install is the owner's work: package admission, the stamp, the registry and Eddy
live there, in a queue with the typed commands. The guest process refuses by name, exit 1.

Two things decide the design:

- a typed `npx create-next-app` may hold the owner's package queue while its child asks for an install;
- the output has to arrive as the install goes, not at its end, and `Ctrl+C` has to stop it.

## Next

Route the three commands to the owner from the guest's npm process. Acceptance: `create-next-app` to a
running project, COI and no-COI where Next.js runs; `create-astro`. Oracle: npm 11.21.3.
