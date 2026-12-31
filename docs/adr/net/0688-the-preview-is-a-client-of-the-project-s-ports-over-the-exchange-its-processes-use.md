# ADR 0688: The preview is a client of the project's ports, over the exchange its processes use

Status: Accepted
Date: 2026-12

> TL;DR: the page asks a server of the project as another process does (ADR-0676). Bodies stream with backpressure, whoever leaves is told, a dead process ends its answers, and no clock ends a live one. The preview's own frames (ADR-0048, ADR-0183) are gone.

## Context

The preview had its own exchange from before the processes had one: every answer was collected in the page and handed over at its end. So SSE was refused with a 502, an NDJSON answer with no end was cut after 30 s, an answer slower than 30 s was a 502, a page that left was not heard, 200 MB lay in the page, and a server that closed its port right after its answer could lose it. A chat, a dev server's event stream and a long poll do all of that. ADR-0017 had deferred this to a later milestone.

## Decision

1. **One exchange.** `bridgeCrossRealmPreview` calls `requestSiblingRealm`; the server answers as it does any process (`registerPort` serves every bound port to the other realms). The frames, their version, scope, sequence numbers and both timers are deleted, and each entry's second serving of its ports with them. `claim` frames (ADR-0186, no-COI) have a channel of their own.
2. **The page makes the table of ports** (ADR-0671 §1: the owner Worker did), before it starts the owner. So it knows at once whether anybody has the port, waits for a server that is busy, and marks the whole project dead when it ends the owner. In no-COI the port's Web Lock tells, as between processes; also on a page that had a Workbench before (`table: false`).
3. **A run that is not the port's owner does not answer for it** (`ownsPort`). ADR-0183's scope kept an ended run's thread, still running, from answering for its successor; the table says the same without a frame field.
4. **What was asked is answered.** `dispose()` of the bridge refuses new requests only: a server may close its port with an answer under way. That its process died, the realm's lock tells (ADR-0676 §4; in no-COI its Worker goes with it, ADR-0691), 2 s after `process.exit()`: Chromium keeps a parked thread's locks that long, and the last chunk of an answer may leave in that time.
5. **No clock ends a request.** One that never gets an answer waits, as in a browser, until its page, its server or the project goes.
6. **An `EventSource` gets a network error and an end of stream** where others get a 502 and a broken body (`forEventSource`, service worker). Chromium does not connect again after either of those from a service worker, where it does after a lost connection. A `fetch` with the same `accept` and `cache: 'no-store'` looks the same there (measured, every field and header) and has them too, if an event stream comes back.
7. HTML that a tab or a frame opens has its head at once and its body at its end: the WebSocket bridge script goes into the whole document (ADR-0189 §7: into no other answer). So the page can leave it as any other; until then it is collected, read or not. The script is ASCII and goes between the document's bytes, which keep their charset (UTF-16 alone becomes UTF-8, by its mark). HTML is what the server calls so and what names no type and Chromium shows as HTML: its rule for the first 512 bytes, measured on 108 and 148 and held to the browser of the tests (`tests/fixtures/preview-untyped`), not the MIME Sniffing Standard's. Until they tell, the body waits, and a page that goes ends it; `nosniff` without a type becomes `text/plain`, as Chromium saves such an answer of a service worker and shows one from the network. An answer to save (`content-disposition`) gets no script. The script pushes a `<meta charset>` in `<body>` past the 1024 bytes Chromium looks at there (`net/preview-charset-in-the-body`): moved behind what looks like one, it landed in a `<textarea>` or a `srcdoc`. What does it is a file of its own (the script is 23 KB, 15 minified), and so is the exchange: both load with the first bridge (one that did not load stays so until the page is loaded again: Chromium keeps the failure), a page takes `@riftydev/net/page` for its start.
8. An upload is collected in the service worker and in the page before the server has it.

Rejected:

- A third version of the preview's frames with credit and cancel: a second copy of ADR-0676's, with its own faults to find.
- Telling the death of a process by its port leaving the owner's list, which is sooner: the same event is a `server.close()` with an answer under way.

## Consequences

- Chromium gives a service worker about 5 minutes to answer with a head; then the page's request fails. A body that has begun has no such limit (measured: 6 minutes, 340 s of it silent).
- Chromium does not tell a service worker that a page gave up before the head (`net/preview-leaves-before-the-head`).
- A server that is gone is a 502 of ours, not a failed connection: the browser cannot be told to show its own page.
- Proof: `tests/browser-unit/preview-streams.spec.ts` and its no-COI twin run one page and its server in live Node and in rifty.

## Corrections

- 2026-12-28 (issue #1923): §7, untyped text waits for its 1024th byte or its end, as Chromium does with one from the network; one that breaks before gives an error and no byte.
- 2026-12-29 (C01): §3 holds within a project only: a realm without a table owns every port, so an SDK sandbox's Worker took Workbench's preview requests on its port, and Workbench's server the SDK's. A table names its project (`PortTable.project`); its realms' loopback channels (HTTP, TCP) carry it, another project's server on that port hears none of their requests. Not covered: the port's WebSocket channel, named by the port alone (both servers take a preview's socket), and an SDK sandbox on Workbench's own page. While two tabs serve one port, a preview frame's requests get a 503 (ADR-0160). Proof, a host page's requests: `tests/browser-unit/preview-two-projects.spec.ts`.
- 2026-12-31 (C28, PR #2187): the wait of 2026-12-28 is not for a body Chromium knows by its start, a signature of its `kMagicNumbers` (`From`, `>From`, `#!`, `%!`, JPEG, `ID3`, `MZ`, …): it goes at once, open or broken, without the script.
- 2026-12-31 (C04, PR #2170): §6's end of stream holds for GET alone, the one method of an `EventSource`: another method with that `accept` and `cache` has its event stream as it came, broken as in a browser on Node; the network error for a 502 holds for every method (`tests/browser-unit/preview-stream-breaks.fault.spec.ts`).
