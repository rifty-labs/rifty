---
area: runtime-js
status: draft
title: SolidStart's dev server answers its first requests with 503 in two runs of three
created: 2026-12-27
why: "the page opened when `vite dev` says it is ready shows `Vite environment \"nitro\" is unavailable`; Node answers 200"
user_story: As a developer with a SolidStart project, I want the preview to show the page when `npm run dev` is ready, but today it often shows an error page
sources: ["ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench"]
---

## Context

@solidjs/start 2.2.5, nitro 3.0.260610-beta, env-runner 0.1.16, vite 8.4.5; `npm run dev` (`vite dev`).
`GET /` as soon as the port listens, then an iframe on `/`:

| | `GET /` | iframe |
|---|---|---|
| Node v24.16.0, 3 runs | 200 | the page |
| rifty, run 1 | 503 | the page after 5.5 s |
| rifty, run 2 | 200 | the page |
| rifty, run 3 | 503 | 503, still the error page 97 s later without a reload |

The 503 is nitro's own:

```
NitroViteError
Vite environment "nitro" is unavailable
  httpError            nitro/dist/runtime/internal/vite/dev-worker.mjs:208:17
  ViteEnvRunner.fetch  nitro/dist/runtime/internal/vite/dev-worker.mjs:77:13
```

Not measured: when run 3 begins to answer 200. `npm run build` exits 0 in both.
Dedup: nitro and SolidStart are in no item, trap or compat row.

## Question

What makes the environment late: does Vite say it is ready before nitro's Worker has loaded its
environment in Node too (and wins the race there), or is a message or start order different in rifty?
Cause not established.
