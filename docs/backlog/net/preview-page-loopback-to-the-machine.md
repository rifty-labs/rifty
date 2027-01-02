---
area: net
status: draft
title: A preview page's link to a loopback port no program listens on, or by `ｌocalhost`, reaches the user's machine
created: 2027-01-02
why: ADR-0676 makes a guest's loopback the project, never the machine's own localhost; a link of the page there, and a deployed public `https:` site asking the machine's loopback, go to the user's machine
sources: ["C72 step 1, Chromium 148 (Playwright 1.60) beside Node 24.16 servers, on #2333's branch c011577f0b: C72/found-on-main.md, C72/out in the fixes-3 evidence", "C07 review on main d6488c5f3f, found-on-main 2: C07/review/preview/rv-base.txt in the fixes-3 evidence", ADR-0676, ADR-0702]
code: [packages/net/src/cross-realm/preview-address-script.ts, packages/service-worker/src/preview-bridge.ts]
---

## Context

Chromium 148. Node beside it: each reaches the server at that port.

- **A link to a port the project does not listen on** (COI and no-COI, `c011577f0b`): the machine's server there hears
  `GET /c?k=link-q`; a `WebSocket` to the same port closes with 1006 and the machine hears nothing. ADR-0676 makes a
  guest's loopback the project, ADR-0702 refuses `ws://localhost:<nobody>`: the link agrees with neither (`C72/out/coi-main.txt`).
- **`http://ｌocalhost:<port>`** (a full-width letter), the project listening on that port (COI, main `d6488c5f3f`; the
  routing files unchanged on main `6221840470`): link and form reach the machine (it hears `GET /link`, `POST /form`), a
  redirect of the project's server there answers 502 (`socket hang up`), a `WebSocket` 1006. Every other of C07's eleven
  spellings reaches the project.
- **A deployed public `https:` site** (no-COI, `--ip-address-space-overrides=127.0.0.1:<port>=public`): every request of
  the page to `http://localhost:<port>` (`fetch`, XHR, `img`, `script`, `link`, a module, `import()`, `EventSource`, a
  Worker's, all 12 spellings) fails (`Failed to fetch` / `error`); `sendBeacon` returns `true`, nothing is heard; console
  `Permission was denied for this request to access the loopback address space`. Granted `local-network-access`, the
  request reaches the machine. Headless Chromium refuses by itself; whether a normal window asks the user was not seen
  (`C72/out/nocoi-main-https-public*.txt`).

Dedup: `service-worker/preview-requests-that-reach-the-host` is documents answered by the host's server;
`net/outside-redirect-to-the-machine-loopback` an outside server's redirect. The page's own `fetch` to
`http://localhost:<port>` of the project is C72's fix, with its own record.
