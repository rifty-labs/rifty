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

- False `uncached data in generateViewport()` / `generateMetadata()`: `next-tick-order-as-node`.
- `⨯ unhandledRejection` for `process.memoryUsage` and `v8.getHeapStatistics().used_heap_size`: only without
  cross-origin isolation, where nothing measures them and the user has not decided (ADR-0639 §4); with it both answer.
- `next.config.ts` that imports a neighbour `./cfg.ts`: rifty runs no `.ts` file yet.

## Without COI

2026-12-27: `startBin` serves the page of 16.5.3 (ADR-0693); `npm run dev` has its preview by the `ports` event, an edit is
a hot update (ADR-0706).
On a page of another host than `localhost`, `127.0.0.1` too, Next refuses its `/_next/hmr` socket and React does not
take the page over, as in Node; `allowedDevOrigins` names the host.

## Acceptance

`npx next dev --webpack` in the Workbench terminal: the page, an edit without a reload, and a log with no
`⨯` line Node does not print.
