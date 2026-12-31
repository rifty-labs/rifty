# ADR 0739: TLS between a project's programs, and to its pages, is Node's own over OpenSSL

Status: Accepted
Date: 2026-12-29

> TL;DR: `tls.createServer`, `https.createServer`, `http2.createSecureServer({ allowHTTP1: true })` and their clients
> inside the project make real TLS: Node's `lib/internal/tls` and `src/crypto` over OpenSSL, in wasm, read at first use.
> No stand-in that looks like TLS. The preview opens a real connection too and takes a self-signed certificate.
> Outside the project TLS stays the browser's (ADR-0181). Four steps; this is the plan and its numbers.

## Context

A browser gives a page no TLS of its own, so every TLS server refused by name (ADR-0010). Since ADR-0707 the programs of
a project pass bytes of any protocol, TLS records too; only the two ends are missing.

Real programs, Node 24.16.0 and rifty (`main` a037b33487, COI Workbench), 2026-12-28. Node serves all of them. "Scouted":
an HTTPS server without encryption put in for the test, to see what a program meets behind the first refusal; one GET of
the preview.

| program | rifty stops at | scouted |
|---|---|---|
| Vite 7, `@vitejs/plugin-basic-ssl` or `server.https` | `http2.createSecureServer`: Vite's HTTPS server is that one, with `allowHTTP1` | the page opens |
| webpack-dev-server 5, `--server-type https` | `https.createServer` | the page opens |
| `http-server -S`, Express 5 with `selfsigned` | `https.createServer` | the page opens |
| Next 16, `--webpack --experimental-https`, own key | not run | the page opens |
| Next 16, `--experimental-https` without a key | `mkcert` has no binary for the platform; Next itself falls back to HTTP | needs no TLS |
| Fastify 5 `https`, Koa 3; Fastify `http2` with `allowHTTP1` | `https.createServer`; `http2.createSecureServer` | not run |
| tests that call their own server: supertest, axios, got, node-fetch, undici, `fetch`, `wss`, client certificates | the server; the client at `ca`, `rejectUnauthorized` or the loopback host | a server without TLS is no help |
| nock 14, msw 2 over `https` | nothing: as in Node | — |

What a program can tell of a server that only looks like TLS (`reference/tls/seen-by-a-program.cjs`, Node 24.16.0): a
strict client gets `DEPTH_ZERO_SELF_SIGNED_CERT`, a wrong name `ERR_TLS_CERT_ALTNAME_INVALID`; a key of another
certificate `ERR_OSSL_X509_KEY_VALUES_MISMATCH` as the server is made; HTTP to the port `ECONNRESET`, with
`ERR_SSL_HTTP_REQUEST` at the server; the fingerprint of `getPeerCertificate()` is the certificate's. got reads
`authorized`, undici `alpnProtocol`, Express, Koa and Fastify `encrypted`.

Measured with OpenSSL 3.5.6 of Node's tree by the pinned toolchain of ADR-0630 (`docs/backlog/net/reference/tls`):

| | gzip |
|---|---|
| `node-crypto.wasm`, its code → with TLS 1.2 and 1.3 | 701 → 885 KB |
| Node's JS for `tls`, `https`, X.509, no comments | 20 KB |
| root certificates | 130 KB |
| HTTP/2 later: nghttp2, Node's JS | 54 + 26 KB |

A handshake, both ends in one thread: 16–19 ms the first, then 4–5 ms. 10 MiB through both ends: 170 ms. In a Node process.
It talks TLS 1.3 to Node's own client and server.

A cold first use in Chromium 148, a worker, fresh browser, gzip over localhost, 8 runs, median (`cold.mjs`): read, compile and
start 10.4 ms with today's code, 9.6 ms with TLS in it: no difference. The network adds its own time for 180 KB, once: 29 ms at
50 Mbit/s.

## Decision

1. **Node's code.** `src/crypto/crypto_{tls,context,x509,common,bio,clienthello}.cc` as they are, over the V8 stand-in of
   ADR-0630, `lib/internal/tls/*`, `lib/{tls,https}.js`, `lib/internal/crypto/x509.js` through the ADR-0580 conveyor. A
   first compile names about 150 gaps in the stand-in, most of them `StreamBase`'s. Checked by Node's own tests (214
   `test-tls-*`, 63 `test-https-*`).
2. **The same file**, `node-crypto.wasm`: a second one would hold `libcrypto` twice. A program that needs only keys pays the
   180 KB of download, and no measurable time to compile. Split if step 2 brings over 100 KB more, or 30 ms.
3. **Bytes are the project's**: the channel of ADR-0707. Outside the project nothing changes: the browser's TLS, its refusals.
4. **The preview is a client**: in the server's process the bridge opens a TLS connection for a page's request, over HTTP/1.1.
   So `encrypted`, `getProtocol()`, SNI and ALPN are true, and there is no second way in. It accepts any certificate: the
   user opens their own project, and would press "proceed" in a browser. Nobody adds `x-forwarded-proto`: Node has none.
   Shipped without two parts of this: `Origin` and `Referer` of such a page still name `http:` (its address in the preview
   is `http:`), and its WebSocket reaches the server past TLS (`encrypted` is `undefined` there).
5. **HTTP/2** is not made here. `http2.createSecureServer({ allowHTTP1: true })` offers `http/1.1` alone; without
   `allowHTTP1`, and to a client that offers `h2` alone, it refuses by name.
6. **No root certificates.** Servers of the project need none; `tls.rootCertificates` refuses by name.
7. **`next dev --experimental-https` without a key** stays on HTTP, as Next decides.

## Steps

1. An `http.Server` reads its requests off bytes (ADR-0705, Corrections). No TLS, no wasm growth.
2. TLS in the wasm: `X509Certificate`, `createSecureContext`, `tls.createServer`, `tls.connect` to the project's ports;
   STARTTLS of `nodemailer` and `smtp-server`.
3. `https.createServer`, `https` clients inside the project, the preview. webpack-dev-server, http-server, Express, Koa,
   Next, tests that call their own server.
4. `http2.createSecureServer` with `allowHTTP1`. Vite.

No single step opens most of the programs: the dev servers need 1–3.

## Rejected

- **Looks like TLS, encrypts nothing.** Almost no bytes, and the dev servers open. To say no lie it would refuse every
  client of the port, `requestCert`, `SNICallback`, `ALPNCallback`, `getCipher`, `getProtocol`, `getPeerCertificate`; tests that
  call their own server stay broken; all of it is thrown away with the first real handshake.
- **OpenSSL under a binding of ours.** Less of a stand-in, but the behaviour of `TLSSocket` (1,800 lines of JS, 2,300 of C++)
  would be ours to write and to prove.
- **The preview past TLS**, straight to the server's listener: a second way in, with fields made up.

## Consequences

- A program that only signs a token reads a larger file (§2).
- Compat, when each step ships: no certificate warning in the preview; HTTP/1.1 where Chromium would take h2.
- `net/tls-between-own-programs` is step 2's item.
