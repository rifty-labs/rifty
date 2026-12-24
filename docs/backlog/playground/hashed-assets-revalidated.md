---
area: playground
status: draft
title: play.rifty.dev makes the browser revalidate every hashed file on every process start
created: 2026-12-24
why: Each Node process or thread loads about 20 kernel files; with `max-age=0, must-revalidate` each start waits for several round trips to the server, though a name with a content hash never changes
user_story: As a playground user on a slow network, I want `node x` to start from the browser's cache, but today every start asks the server for each file again
sources: [docs/public/hosting-netlify.md, PR-1455]
code: [apps/playground/public/_headers, netlify.toml, apps/playground/build/workbench-workers-plugin.ts]
---

## Context

Read 2026-12-24: `curl -I https://play.rifty.dev/assets/index-….js` answers `cache-control:
public,max-age=0,must-revalidate` (Netlify's default; `_headers` sets no caching).

Published files, Chromium, medians from `new Worker` to the loaded kernel (review of PR #1455, busy machine):

| hashed files | round trip, ms | static entry, ms | `import()` entry (PR #1455), ms |
|---|---|---|---|
| `immutable` | 40 | 176 | 86 |
| `immutable` | 100 | 112 | 38 |
| revalidated | 40 | 331 | 310 |
| revalidated | 100 | 473 | 527 |

In the way: `assets/` also holds three names without a hash (`quickjs.wasm`, `node-crypto.wasm`,
`zlib.wasm`) that must stay revalidated, and Netlify is said to ignore what follows `*` in a path
(its forum; not tried), so `/assets/*.js` would cover them too. Whether a more specific rule replaces a
wider one needs a deploy preview to tell.

## Challenge

challenge: 2026-12-24 — not run (factual capture)
