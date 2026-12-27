---
area: service-worker
status: draft
title: A new window or frame of the preview goes to the wrong page where the program's intent is not its navigation
created: 2026-12-27
why: a navigation without a client is put to the program's pages (ADR-0690), and they know what they meant to do, not what the browser did
user_story: As a developer whose app opens a payment window with "Please wait" in it, I want the window to load my `/pay`, but today it shows the host's page
sources: [ADR-0690, PR-1731-review]
code: [packages/net/src/cross-realm/preview-address-script.ts, packages/service-worker/src/preview-frames.ts]
---

## Context

Seen 2026-12-27, Chromium 148, a `node:http` program at 5173 in a preview frame.

1. The program's navigation goes to the host (it did not before ADR-0690):
   `const p = window.open(''); p.document.write('<p>wait</p>'); setTimeout(() => { p.location.href = '/pay'; }, 300)`.
   The same with an `iframe` written into, and with a blank `iframe` in an open shadow root.
   `document.write` takes the window's listeners off and gives it the opener's address, so the page
   no longer sees its blank window leave.
2. The host's navigation goes to the program, at exactly the same address:
   - a right click on a link, the menu closed, then within ten seconds the host opens that address;
   - a click on `<a download>`, or a cancelled `click()` of a detached link, then the same;
   - an `iframe loading="lazy"` far below the screen, not loaded yet: as long as it waits;
   - a router that `intercept()`s a navigation (Navigation API): its address, once.

Declared in `docs/public/compat/http.md`, "Address of a page in the preview".
