---
area: service-worker
status: draft
title: "Preview: document.cookie is the host page's, and a login is lost with a reload of the host"
created: 2026-12-28
why: a program that reads or writes its cookies in the browser (js-cookie, a CSRF token in a cookie, a theme) gets the host's, and its server never hears of what it wrote
user_story: As a developer of an app with a login, I want its scripts to read its cookies and the login to survive a reload of the editor, but today both are lost
sources: ["ADR-0732", "by the code, 2026-12-28: the store is in the memory of the host's page"]
code: [packages/net/src/cross-realm/preview-cookies.ts, packages/net/src/cross-realm/preview-address-script.ts]
---

## Context

HTTP and WebSocket of a preview page have the project's cookies (ADR-0732). Not done:

- `document.cookie` and `cookieStore` are the browser's: they read the host page's cookies and write there.
  A CSRF token sent back from a cookie (axios `XSRF-TOKEN`, Angular) is not found.
- The store lives as long as the host's page. On localhost a session cookie lives as long as the browser, one
  with `Expires` longer.

The store has the rules for both already (`set(…, byScript)`, `get(…, 'script')`), compared with Chromium.

## Next

RED first beside Node with Chromium: `document.cookie` written, then read by the server; a login, the host
reloaded. The agreed shape: kept beside the project, not among its files, and gone with it; session cookies
survive a reload of the host, not a new opening of the project.
