---
area: playground
status: draft
title: The preview panel leaves a page that only a document is given for a JSON API
created: 2027-01-01
why: the panel asks a port's root with any Accept, so a root that gives HTML only to a document is no page to it and yields to an API that opens later
sources: [https://github.com/rifty-labs/rifty/pull/2306]
code: [apps/playground/src/components/preview-panel-core.ts, apps/playground/src/components/PreviewPanel.tsx]
---

## Context

Finding, audit H06 part 2. `ask()` fetches a port's `/` with `Accept: */*`; `newestPreview` shows the newest port
whose answer is below 400 and `text/html`, or the newest of all while none is. The frame asks with a document's
`Accept`, so the two may get different answers.

Page on :4300, JSON API on :5300, the real panel in Chromium, `main` 2227e85790. A tab on :4300 shows the page in
every row:

| `/` of :4300 | alone | API opens later | API opened first |
|---|---|---|---|
| HTML to anyone | page | page | page |
| HTML to `text/html`, else JSON, 404 or 406 | page | **the API's JSON** | page |
| JSON to `*/*`, HTML to a document by q-values | page | **the API's JSON** | page |
| 302 to `/app/`, which is HTML only to `text/html` | page | **the API's JSON** | page |

Real Vite 7.3.6 and 8.4.1 (`appType` spa and mpa) give `index.html` at `/` to `*/*` too: not affected.

## Reproduce

`node repro.cjs` in a Playground terminal, no other server running. The panel shows the page, 3 s later `{"api":1}`:

```js
const http = require('http');
http.createServer((req, res) => {
  const page = (req.headers.accept ?? '').includes('text/html');
  res.writeHead(200, { 'content-type': page ? 'text/html' : 'application/json' }).end(page ? '<h1>page</h1>' : '{}');
}).listen(4310);
setTimeout(() => http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' }).end('{"api":1}');
}).listen(5310), 3000);
```

## Tried, not taken

The probe asks with a document's `Accept` (`text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8`): #2306,
closed; branch `t3/fix-h06-part2-preview-probe-accept` at `da23920117`, with a red test. It mends every row above and
is worse than `main` in three others (same panel, both sides):

| servers | `main` | with it |
|---|---|---|
| a page, then an API with HTML for a document only | the page | **the API's HTML** |
| `/` is `application/xhtml+xml` to who names it, else `text/html`; then a JSON API | the page | **the API's JSON**: the probe asks for XHTML and does not count it a page |
| `/` sends a document to another origin (302), JSON to anyone else | `live`, 2 GETs; the frame has Chromium's error page (that origin sent no headers for COEP) | **`starting`** for the 8 s watched, 20 GETs: the probe's `fetch` fails at the redirect, which reads as no answer |

The first is the usual one: GraphQL servers with their defaults give a landing page to a document.

| `GET /` | `*/*` | a document's `Accept` |
|---|---|---|
| `@apollo/server` 6.0.1, standalone | 400 `application/json` | 200 `text/html` |
| `graphql-yoga` 6.2.1 | 404, no type | 200 `text/html` |

Apollo was run in the panel beside a page; yoga's answers are from Node. So "a front end and a GraphQL API" would lose
the page, to mend a rarer root. An API that sends a document to its `/login` page takes the panel the same way.

The cost: as many GETs, each with a document's `Accept`. GETs that ask for HTML before the page is shown, which a
server that renders only to them renders:

| server | `main` | with it |
|---|---|---|
| fast | 1 | 2 |
| answers in 5 s | 1 | 3 |
| answers in 45 s | 1 | 12 |
| drops connections for 30 s | 1 | 77 |

Counted by #2306's author, not re-measured, on servers that render to any `Accept`. How much later a slow page
given only to a document is shown was not measured.

## What a repair needs

A rule that tells "HTML only to a document" from "HTML to anyone": the first keeps a panel that shows it, and does
not take the panel from a page. That is a second request per port or one more state, not another header.

Come back with a matrix that has real API servers (`@apollo/server`, `graphql-yoga`) beside a page, in each order of
opening, against `main`.
