---
area: net
status: draft
title: http.request by a host that is no name to Node, yet a URL's loopback, reaches the project
created: 2027-01-01
why: a program that passes `{ host: '127.0.0.1.' }` or `{ host: '%6Cocalhost' }` gets its own server's answer here and `ENOTFOUND` in Node, so a mistake in a host works here and fails on a real machine
sources: ["C07 matrix against Node 24.16.0, parity-runner and Chromium, 2027-01-01", tests/fixtures/loopback-spellings.ts]
code: [packages/net/src/http/client.ts, packages/net/src/http/client-request.ts]
---

## Context

Node 24.16.0 on Linux, a server of the same program at `listen(0)`:

```js
http.get({ host: '127.0.0.1.', port }) // Node: getaddrinfo ENOTFOUND 127.0.0.1.; rifty: the server's answer
http.get({ host: '%6Cocalhost', port }) // Node: getaddrinfo ENOTFOUND %6Cocalhost; rifty: the server's answer
```

Also `127.1.`, `0.0.0.0.`, `127%2E0.0.1`, and an upgrade request by the same options. `getaddrinfo` reads no
number with a dot after it and decodes no `%`; the request's URL does both (`127.0.0.1`, `localhost`), and
`routeClientRequest` asks the URL. Nothing goes outside: `net.connect` by such a host gives Node's
`ENOTFOUND` (C07, `socket-peer.ts` `nowhere`); `tls.connect`, `https.request` by options and `dns.lookup` refuse
with `node:dns`'s `NotImplementedError`. So it is with a host a URL cuts (`127.0.0.1\t`, `localhost/`, `own@127.1`):
`http.request` reaches the project, `https.request` refuses.

## Question

Does `routeClientRequest` take the host as the program gave it (the options' `host`, not the URL's), with the
client request's other readers of `host` to follow?
