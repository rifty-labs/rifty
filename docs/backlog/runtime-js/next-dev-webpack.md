---
area: runtime-js
status: draft
title: "`next dev --webpack` serves the page and hot-updates it"
created: 2026-12-23
why: "Next.js 16 is one command away in every tutorial. On main its dev server does not start; with open PRs merged it renders and hot-updates, with false errors in the log."
user_story: "As a developer, I want `npx next dev --webpack` to show my page and take my edits, but today it exits or never listens."
sources: [docs/backlog/runtime-js/next-tick-order-as-node.md, docs/backlog/runtime-js/node-module-builtin-module-class.md, docs/public/compat/incompatible-packages.md]
code: [packages/net/src/http/server.ts, packages/runtime-js/src/builtins/loud-members.ts]
---

## Context

Workbench terminal, Chromium COI, 2026-12-23. The `create-next-app` project (TypeScript, Tailwind,
`cacheComponents`), Next.js 16.5.3. `--webpack` is needed: Turbopack is native only
(`docs/public/compat/incompatible-packages.md`).

On a throwaway merge of #1024, #1026, #1027, #1040, #1054, #1056 and #1059: `npm install`, `✓ Ready`,
`GET / 200`, the page renders, an edit of `src/app/page.tsx` reaches the open page. Of 7 runs that got
that far the edit arrived in 6–14 s in 6; in one it had not come after 25 s, when the probe stopped
looking. Node: 1 s.

What Next needs of them, taking one out at a time:

| Without | Result |
|---|---|
| #1024 | exits: `NotImplementedError: inspector.url` |
| #1027 | never listens: `http.createServer.options.maxHeaderSize` |
| #1056 | `GET /` is 500: `AsyncLocalStorage.snapshot is not a function` |
| #1040 | not run without it; Next starts its server with `--enable-source-maps`, which main refuses |
| #1054 | exits: `TypeError: args is not iterable`, `fork(path, options)` |
| #1059 | its `require.resolve` `options.paths` alone: page and edit work; all of it: `next.config.ts` does not load |

#1024 and #1026 are on main.

## Left after the merges

- `next.config.ts` that imports a neighbour `./cfg.ts`: rifty runs no `.ts` file yet.

## Measured again, 2026-12-29

main 971c9bb2b9, COI, 16.5.3, against Node 24.16.0. A project with API routes, server actions, `proxy.ts`, `next/image`, `next/font/google` and
Tailwind by PostCSS: `dev --webpack` with hot updates (an edit at once after the page opened: 3 of 3, 2 s), `build --webpack` and `start`
as in Node. The false `uncached data` errors are gone.

- `--experimental-https`: refused, `https.createServer` (compat `http.md`).
- `build` takes 31 to 64 s, Node 10 to 12, on a loaded machine: not analysed (`perf/next-build-worker-start`).

## Without COI

2026-12-27: `startBin` serves the page of 16.5.3 (ADR-0693); `npm run dev` has its preview by the `ports` event, an edit is
a hot update (ADR-0706).
On a site of any name, without `allowedDevOrigins` (ADR-0702).

## Acceptance

`npx next dev --webpack` in the Workbench terminal: the page, an edit without a reload, and a log with no
`⨯` line Node does not print.
