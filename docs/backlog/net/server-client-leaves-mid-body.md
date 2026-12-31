---
area: net
status: draft
title: A response that waits for 'drain' after its `http.get` client left on the head gets other events and write callbacks than in Node
created: 2026-12-31
why: "a server that writes past highWaterMark to an `http.get` client that left and waits for 'drain' (`pipe` too) gets no 'drain' or 'finish' where Node gives them, and write callbacks without error where Node cancels them, or the reverse; a handler that ends only in 'drain' and does not listen for 'close' never ends here"
sources: ["PR #1782 review (Astra, 2026-12-27)", "closed PR #2163", "audit 2026-12-29, unit C12 (S4, not fixed)", docs/public/compat/http.md]
code: [packages/net/src/http/reply.ts, packages/net/src/http/server-socket.ts]
---

## Context

What a program sees: after a client that left on the head, the server's response events and write callbacks are not
Node's; nothing is lost (the client refused the body).

`docs/backlog/net/reference/server-client-leaves-mid-body/program.cjs`: `http.get({ agent: false })` to its own
server, `res.destroy()` in `'response'`; the server writes (`one`: one write, `end()` in `'drain'`; `two`: 10 bytes and
the chunk in one turn, `end()` in `'drain'`; `loop4`: four writes, the usual loop on `'drain'`; `pipe`: three
chunks; `endNow`: `end()` right after the write). Main `7b613412fa`, 2026-12-31; rifty the same in the
parity runner (`pnpm -s test:parity repro <that dir>`) and in Chromium 148.0.7778.96 (COI, `node program.cjs` in the Playground terminal, two runs):

    one 100000      Node  drain cb:ok finish close                                         rifty  cb:ok close
    two 100000      Node  drain cb:ok cb:ok finish close                                   rifty  cb:ECANCELED cb:ECANCELED close
    loop4 100000    Node  drain cb:ok drain cb:ok drain cb:ok drain cb:ok finish close     rifty  cb:ok close
    one 20000000    Node  cb:ECANCELED close                                               rifty  cb:ok close
    pipe 50000      Node  drain finish close                                               rifty  close
    endNow 100000   both  cb:ok finish close

For this client only (`req.destroy()` the same). After a destroyed `net` socket no `'drain'` or `'finish'` either, but other
callbacks; after a `fetch` that cancels the events are others.

Node v24.16.0 (Linux, three runs alike): `'drain'` and `'finish'` come while the body fits the OS send buffer, past
it `ECANCELED` and no `'finish'`; so an `end()` only in `'drain'` never runs in Node either, for a large body.
By code reading, rifty has no such buffer: the body goes to a reader that the client's leaving cancels.

Not fixed: audit grade S4. Closed PR #2163 modelled the OS buffer (a 2.5 MiB window); its review in Chromium 148: `one`
got Node's events, but `loop4` one `'drain'`, then `cb:ECANCELED` (Node: four), and `two` stayed as above. Node's own
size is the machine's.

Dedup: `net/http-objects-stream-lifecycle` holds neighbours of one mechanism (a destroy 50 ms after a write; a client
that leaves after the first `'data'`): kernel acceptance Node reports and rifty has not. Compat: http.md row
"`ServerResponse.write` and response flow" ⚠️.

## Next

Owner net. Trigger: a package that waits for `'drain'` or `pipe`s and does not listen for `'close'`. Parity first: the lines above.
