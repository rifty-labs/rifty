---
area: net
status: draft
title: "TLS between two programs of the project"
created: 2026-12-27
why: a mail server that offers STARTTLS, an `https.createServer` and its own client, a dev server with a self-signed certificate work in Node and are refused here by name
sources: [docs/adr/net/0707-programs-of-a-project-meet-at-a-port-with-bytes-of-any-protocol.md]
code: [packages/net/src/https.ts, packages/net/src/net.ts]
---

## Context

Bytes of any protocol pass between two programs of a project (ADR-0707), TLS records too, but neither end can make them:
the browser gives a page no TLS of its own. Node 24.16.0 and rifty (COI and no-COI), the same programs, 2026-12-27:

| program | Node | rifty |
|---|---|---|
| `smtp-server` 3 and `nodemailer` 11, no options | `ESOCKET certificate has expired`: the server's built-in certificate | `tls.createSecureContext is not a function` as the server is made |
| the same, `tls: { rejectUnauthorized: false }` | the mail goes, over STARTTLS | the same |
| the same, `ignoreTLS: true` | the mail goes, no TLS | the same |
| `https.createServer({ key, cert }).listen()` and `https.get` to it | answers | `NotImplementedError` `node:https.createServer` |
| `tls.createServer().listen()` | listens | `NotImplementedError` `tls.createServer` |
| a dev server with a self-signed certificate (`vite` with `server.https`, `next dev --experimental-https`) | serves | the refusal of `https.createServer`; not run |

Without TLS the first program needs `tls.createSecureContext` that makes no connection and a refusal at STARTTLS that
names `ignoreTLS`/`disabledCommands`: not this item.

## Question

How many programs need the encryption itself, not the port it stands on: does the project want a TLS stack between its own programs
(records and handshake in wasm or over WebCrypto), or a declared stand-in that hands the bytes over in the clear?
