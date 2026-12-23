---
area: npm-client
status: draft
title: npm install keeps an old peer when only the package that needs it is raised
created: 2026-12-23
why: rifty installs no peers, so a raised package keeps the lock's old peer and the lock no longer passes npm ci
user_story: As a developer raising react-dom to 19 with react undeclared, I want npm install to bring react 19 as npm does, but today react 18 stays until a second install and real npm ci refuses the lock.
sources: [PR #1016 review round 3, docs/backlog/npm-client/npm-11-peer-placement-authority.md]
code:
  - packages/npm-client/src/installer-walk.ts
  - packages/npm-client/src/installer-peers.ts
---

## Context

Live registry, 2026-12-23, npm 11.21.3, Node 24.16.0. npm's lock of `react-dom@18.3.1`, then
`package.json` says `19.0.0`, one `npm install`:

| `react` in package.json | npm | rifty |
|---|---|---|
| absent | react 19.3.1, scheduler 0.25.0 | react 18.3.1 stays; a second install brings 19.3.1; real `npm ci` over the first lock: `EUSAGE` |
| `18.3.1` | `ERESOLVE` | installs react-dom 19.0.0 beside react 18.3.1 |
| raised to 19 too | react 19.3.1 | the same tree |

## Acceptance

- Row 1: one install gives npm's versions, and real `npm ci` takes the lock.
- Row 2: `ERESOLVE` before `node_modules` or the lock change.
- Row 3 stays (`npm-real-projects.parity.test.ts`).

Same resolver as `npm-11-peer-placement-authority.md`; take them together.
