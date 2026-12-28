---
area: playground
status: draft
title: "`run().ready` of an `npm run dev` or Vite project names the first port of the list, not the page's"
created: 2026-12-27
why: A web server at 5173 with an API at 3001, both opened by `npm run dev`, is ready at 3001, and the host shows the API
sources: [docs/adr/playground/0155-terminal-node-file-command-arbitrary-entry-supervised-child-multi-port-preview.md]
code: [packages/workbench/src/workbench/preview-readiness.ts, packages/workbench/src/workbench/node-project-runtime.ts, packages/workbench/src/workbench/vite-project-runtime.ts]
---

## Context

`candidateFor` takes the first entry that `matches`: the lowest port of a process, of several processes the one
launched first. In Chromium, `npm run dev` of one program with a page on 5173 and an API on 3001 that
answers `/` with a JSON 404:

| Opened | `ready` | List |
|---|---|---|
| both at once | 3001 | 3001, 5173 |
| the API first, the page 1.5 s later | 3001 | 3001, 5173 |
| the page first, the API 1.5 s later | 5173 | 3001, 5173 |

Any answer proves a port, a 404 too. `ready` settles once, so the page's port never replaces the API's.

A `vite` project asks only for `source === 'node'` (read, not run). The playground passes it a `--port`, but
cannot ask for that port alone: Vite moves to the next one when it is taken
(`vite-strictport-fallback-proof.md`). A `vite` project of the public API and an `npm-dev-server` one have
no port of their own to prefer.

Who can choose today (read, not run):
- no-COI SDK: nobody; with #1813, not in `main` yet, the page, from the `ports` event of `sandbox.runtime`.
- `@riftydev/workbench`: nobody, `ready` gives one port. The list is in `/playground` alone.
- The playground's panel does not use `ready`: it goes to the newest port, of several at once to the
  last in the list, unless the user picked one. So an API that starts after Vite takes the panel.

Not the cause of the `node-server` case: there the owner put the wrong port in the list.

## Question

By what does `ready`, and the panel with it, tell the page's port from an API's?

- **The port that answers `/` with `text/html`.** Any tool, no setting. Each port is asked, not one: a line
  in the API's log. An API may answer HTML too (Express: a 404 page), so a 2xx or 3xx is asked for as
  well. A project of an API alone has no such port: after a wait it gets the lowest, so its `ready` is
  late by that wait.
- **The port of the process that runs Vite.** No request, no wait. Needs a list of tools by name, which
  the registry avoids on purpose (`createPreviewRegistry`), and says nothing of `node server.js`.
- **A port the project names.** Exact and the smallest. The host has to know it, and Vite may move from it.
