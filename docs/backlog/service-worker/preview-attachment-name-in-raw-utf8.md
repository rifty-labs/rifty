---
area: service-worker
status: draft
title: A plain visit to an attachment garbles a file name sent in raw UTF-8
created: 2026-12-27
why: "a server that writes `filename=\"файл.csv\"` as UTF-8 bytes, not as `filename*`, gets its file saved as `Ñ_Ð°Ð¹Ð».csv` when the page goes to it (`location.href = '/export'`, a link without `download`), without a word"
user_story: As a developer of an export, I want the file to keep its name in the preview, as in a browser on Node, but one opened without `download` has its bytes read as Latin-1
sources: ["PR #1768 review, 2026-12-27: Chromium 148, COI and no-COI, against live Node 24.16.0"]
code: [packages/service-worker/src/preview-redirect.ts, packages/service-worker/src/route-preview.ts]
---

## Context

Node writes a header's characters as bytes, so such a server sends `Buffer.from(name).toString('latin1')`. Chromium
reads those bytes as UTF-8 from the network, and as Latin-1 in an answer of a service worker. A link with `download` is
right already: `asDownload` escapes them (`escapeBytes`), but a `%20` written out in such a name becomes a space there.

## Next

RED first: a row in `tests/fixtures/preview-download.ts`, a visit without `download`, live Node beside it. Then
`escapeBytes` on `content-disposition` of every answer that goes to the browser. `res.download()` of Express sends
`filename*` and is right.
