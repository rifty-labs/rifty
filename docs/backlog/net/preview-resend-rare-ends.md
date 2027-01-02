---
area: net
status: draft
title: A page's request whose connection ends in a rarer way than unanswered fails in the preview, where Chromium sends it again
created: 2026-12-31
why: "a page of an `https.Server` of the project gets a 408 or a failure Chromium hides from it, a page of an `http.Server` a 502 for any request whose kept connection is dropped"
user_story: As a developer opening my server in the preview, I want a lost connection to look to my page as in Chromium, but today only an https request that ends without a byte of the answer goes again
sources: ["PR #2211 review, 2026-12-31: one server file and one page script, Node 24.16.0 + Chromium 148.0.7778.96 against the COI preview; Chromium 148 `net/http/http_network_transaction.cc` (`HandleIOError`, `ShouldResendRequest`, `DoReadHeadersComplete`)"]
code: [packages/net/src/https-page.ts, packages/net/src/cross-realm/preview-port.ts]
---

## Context

The connection had served a request before. `https.createServer`, `GET` and `POST` alike:

| the server | Chromium | preview |
|---|---|---|
| answers `408` | sends it again, on another connection | the page gets the `408` |
| sends part of the head, then resets (RST) | sends it again | fails, as at a FIN there (Chromium fails at the FIN too) |
| sends `100`, `102` or `103`, then closes | `200`, empty | fails |
| drops every used connection, the page's other requests giving theirs back meanwhile | sends it until a new connection: a `POST` up to 20 times in 120 tries, 51 at most (`kMaxRetryAttemptsOnConnectionErrors` = 50) | seven times at most, the last on a new connection |

The last is rifty's choice: seven is what Chromium sends with its six connections and nothing beside.

`http.createServer`, the connection dropped unanswered: Chromium sends the request again, `GET` and `POST`. The
preview asks every request on a connection of its own (the server sees `new` each time), so it fails with a 502.

`preview-port.ts` asks a page's `GET`/`HEAD` once more on `LostAnswer` "as its browser does …; never a form".
Chromium resends a form too, and never on a new connection. The rule itself is rifty's: the server may have run
the request, only the answer's frame was lost. Its comment names the wrong reason.

Left by the review of #2211 (head `51756252`):

- To go again, `askTlsForPage` reads a page's whole upload first (`https-page.ts:61`) and writes it in one: a 64 MB
  upload keeps the server's thread ~0.55 s, 0.06 s before #2211 (the review's measure in Node; not repeated here).
- `ENDED` (`https-page.ts:18`) holds `EPIPE`, which `pipe.ts` gives a write after the peer's end and Chromium counts
  as `ERR_CONNECTION_RESET`; the review saw none in its probes, and no row turns red without it.
