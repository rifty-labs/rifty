---
area: playground
status: draft
title: The first open of a starter link asks for its snapshot only once the owner Worker runs
created: 2026-12-28
why: About 0.4 of 7.7 s at 20 Mbit/s and 0.8 of 3.5 s at 100; declined for now, since the way there needs a public option.
user_story: As a developer opening a starter link for the first time, I want its files to come while the page's code does, but today the download starts 1.3 s in.
sources: [PR-1939]
code: [apps/playground/src/main.tsx, apps/playground/src/glue/project-boot-policy.ts, packages/workbench/src/workbench/playground.ts, packages/workbench/src/workers/owner-package-state.ts]
---

## Context

Navigation to the preview's first paint, Vite 7 starter, 50 ms round trip, HTTP/2 with brotli, median of n, measured
2026-12-28. Prototype: the page fetches as its HTML is parsed, the owner takes the bytes over a `BroadcastChannel`.

| open, link | today | from the page | n each |
|---|---|---|---|
| first, 20 Mbit/s | 7.68 s | 7.32 s | 8, order ABBA |
| first, 100 Mbit/s | 3.54 s | 2.78 s | 5, not alternated |
| second, 20 Mbit/s | 0.98 s | 1.10 s | 8, order ABBA |
| second, 100 Mbit/s | 1.17 s | 1.03 s | 5, not alternated |

At 20 Mbit/s the request leaves 0.95 s earlier and the file ends 0.48 s earlier: it shares the link with the code. The
second open asks for no snapshot; whether its +0.12 s is noise is not proven. A `<script>` in the HTML gains no more than `main.tsx`.

**The HTTP cache does not hand the file over.** With the page and the owner fetching one URL at once, the owner's `fetch`
failed with `network error` in 12 opens of 12, immutable or revalidated, and the starter fell to `npm install`. Cause not looked into.

Where it would go:

1. `main.tsx`, before `startPageEntry()`: a `?preset=` of an instant starter and no `rifty.hasActiveProject` hint.
2. An option of `openPlaygroundWorkbench`: the URL and the started response, its stream transferred to the owner.
3. `owner-package-state.ts`, the snapshot's `resolve`: the same URL is read from it, under today's bounds, hash and errors; unused, it is cancelled.

Prototype and stand: local branch `local/early-snapshot-probe`, 1a6977b54ae0. Its core, put into a copy of the build:

```js
// page
const b = fetch(url).then((r) => r.arrayBuffer()), h = new BroadcastChannel('early');
h.onmessage = (e) => { if (e.data === 'want') b.then((x) => h.postMessage(x)); };
// owner, in place of fetch(url)
new Promise((ok) => {
  const h = new BroadcastChannel('early');
  h.onmessage = (e) => { if (e.data !== 'want') { h.close(); ok(new Response(e.data)); } };
  h.postMessage('want');
});
```

## Decisions

- 2026-12-28 — not now: the gain does not pay for a permanent public option and a second way in, while the tar.gz of
  `playground/baked-snapshots-in-the-json-container` saves about 1.0 s by size with neither.

## Question

Measure again once the snapshots are tar.gz. Worth doing if more than 0.5 s is left at both 20 and 100 Mbit/s.
