---
area: npm-client
status: draft
title: "`npm start`, `npm restart` and `npm run env` without such a script do what npm does"
created: 2026-12-24
why: npm 11.21.3 has a default for each (`node server.js`, `npm stop --if-present && npm start`, `env`); rifty says `missing script` and exits 1
user_story: As a developer with a `server.js` and no `start` script, I want `npm start` to run it, but today rifty reports a missing script
sources: [docs/public/compat/package-tooling.md, docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md]
code: [packages/workbench/src/glue/npm-scripts.ts, packages/workbench/src/glue/npm-route.ts]
---

## Context

Probed 2026-12-24 (Node 24.16.0, npm 11.21.3): all three exit 0; `start` only when `server.js` exists.
rifty's runner knows only the scripts package.json names, typed or started by a program.
`npm start --if-present` goes to the original npm and works.

## Next

After the manifest is read and has no such script, the default runs as a script line of rifty's runner.
Parity first against npm 11.21.3: the default, a script of that name beside it, `pre` and `post`.
