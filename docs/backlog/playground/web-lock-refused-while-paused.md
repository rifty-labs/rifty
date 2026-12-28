---
area: playground
status: draft
title: Opening a Workbench while a debugger pauses the page can fail on a refused Web Lock
created: 2026-12-28
why: Chromium refuses a lock it grants in a pause; `net` asks again, the other users of `navigator.locks` on a page do not
user_story: As a developer with a breakpoint in my host page, I want the Workbench to open when I continue, but `openWorkbench` can reject with "The provided callback is no longer runnable."
sources: [CI probe 52225881029]
code: [packages/workbench/src/workbench/open-workbench.ts, packages/workbench/src/support/check-sandbox-support.ts, packages/shell/src/repository-lock.ts]
---

## Context

Chromium 148: a lock granted while a debugger has the page paused is refused with an `Error` whose text ends in
"The provided callback is no longer runnable." (run: 18 of 5421 requests beside `window.open` under Playwright,
1 beside 20 breakpoints). `packages/net/src/cross-realm/realm-life.ts` and the preview's page script ask again.

By reading, not run:

- `openWorkbench` (`rifty:workbench:v1`): `openWorkbench()` rejects with that error; a second call can succeed.
- `checkSandboxSupport`: `page-locks` is reported as failed in a browser that has the locks.
- `repositoryTurn`, `freeRepositoryTurn`: a git write would fail with that error on a page. The callers found run in
  a Worker, and none was refused there (one run without rifty: 0 of 22 660 beside `window.open`, breakpoints of the
  page and of the Worker, `alert()`; of the page's 600 of 1990 beside `window.open`).
