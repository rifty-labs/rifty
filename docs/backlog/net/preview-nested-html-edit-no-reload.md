---
area: net
status: draft
title: Preview page of a nested HTML file does not reload when that file is edited
created: 2026-12-23
why: Vite's client compares the edited file's path with `location.pathname`, which in the preview starts with `/preview/<port>`, so only `/index.html` edits reload the page
user_story: As a developer of a multi-page Vite project, I want an edit of `about/index.html` to refresh the open page, as on localhost, but today the preview keeps the old HTML until I reload it by hand.
sources: [docs/public/compat/vite-command.md, PR-1023-review]
code: [packages/net/src/ws/browser-client-script.ts]
---

## Context

Found in the review of PR #1023. Workbench `projects.vite()`, no Vite config, Vite 8.4.1, Chromium
(COI), two frames open, each page `<p id="h">…</p>` plus a module script:

- edit `/index.html`: the open page shows the new text after 304 ms;
- edit `/about/index.html`, page `/preview/5173/about/index.html` open: still the old text after 12 s
  (20 s in a second, independent run).

Real Vite 8.4.1 on Node 24.16.0, same files: the nested page reloads.

Vite 8.4.1 `dist/client/client.mjs`, `full-reload`: an update whose path ends in `.html` reloads only
if `location.pathname` is `base + path` (also as `…/` for its `index.html`), or `path` is
`/index.html`. The preview's pathname is `/preview/5173/about/index.html`, so the comparison fails;
`/index.html` passes by its own clause.

## Question

What should a guest page see as `location.pathname` in the preview, or where else can the prefix be
taken out of this comparison without editing Vite's bytes? `location` is not replaceable by a page
script. The same prefix makes a root-relative link (`<a href="/about/">`) leave `/preview/<port>/`
(one reviewer run, HMR socket then not connected; not repeated).
