---
area: distribution
status: draft
title: "No-COI: the page cannot show the server a project command runs"
created: 2026-12-24
why: "`project.run('npm run dev')` serves its port to the project's processes only; the page's `/preview/<port>/` answers 503, so the user never sees the app"
user_story: "As an embedder on a page without cross-origin isolation, I want to show the app `project.run('npm run dev')` serves in my preview iframe, but today only `startBin` has a preview."
sources: [docs/adr/net/0180-cross-realm-http-request-loopback-via-the-preview-broker.md]
code: [packages/rifty/src/sandbox.ts, packages/rifty/src/sandbox-project.ts, packages/workbench/src/workers/no-coi-served-ports.ts, packages/runtime-js/src/ipc/no-coi-child-process.ts]
---

## Context

Review of PR #1475 (2026-12-24, Chromium). A project command's child listens on 36571 and answers the
command itself; `fetch('/preview/36571/')` from the page: 503 `preview-bridge not ready within 3000ms`. A
server in the command's own process is the same, on main too. Node: any client on the machine gets the reply.

The page mounts a preview for one port, the one `startBin` returns (`mountResidentPreview`). Nothing tells
it about any other.

## Question

Three parts, each needs a decision:

1. The port event: a child tells its parent, the owner tells the page, as ports open and close
   (`watchServedPorts` has the full set per process; its `post` goes nowhere here).
2. Several mounted previews: today one, torn at the next `startBin` and at a restart.
3. The public way to the URL: an event or a member of what `project.run()` returns.

COI Workbench does the first two (`node-program-lifecycle.ts`, `workbench-browser-owner.ts`).
