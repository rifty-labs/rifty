---
area: playground
status: draft
title: A server slow for a while and then fast is shown later than before H07
created: 2027-01-01
why: the preview learns sooner that the server is up, so the page's own GET comes while GETs are still slow and takes a slow GET's whole time, not the rest of the spell
sources: [https://github.com/rifty-labs/rifty/pull/2250]
code: [apps/playground/src/components/preview-warmup.ts, apps/playground/src/components/preview-panel-core.ts]
---

## Context

Finding, declared in PR #2250 (H07). The panel probes `GET /`; the first answer points the frame at the page,
which is a GET of its own. Since H07 a probe slower than 4 s is left to answer. A server that answers one GET in
full, yet makes the next one wait the whole time again though it is about to be fast, gets the page's GET
too early. Before H07 the panel had dropped that answer and happened to ask in the fast time.

Lost time, seconds from `listen` to the page (a GET's time depends only on when it came):

| server | before H07 | now |
|---|---|---|
| 95 s for GETs of the first 102 s, then 3 s | 111.2 | 190 |
| 50 s for GETs of the first 60 s, then at once | 61.6 | 100 |
| 30 s for GETs of the first 40 s, then at once | 44 | 60 |
| 120 s for GETs of the first 125 s, then at once | 154 | 240 |
| 150 s for GETs of the first 151 s, then at once | 154 | 300 |

The last two rows are the worst of two sweeps: slow spell in 5 s steps up to 200 s × GETs of 5, 10, 20, 30, 40,
50, 60, 80, 95, 120 and 150 s (85 of 440 later than before); spell in 1 s steps up to 300 s × GETs in 5 s steps up
to 150 s (1654 of 9000 later).

The loss is always less than the time of one GET: the page never takes over twice that, which is what a server
that stays slow takes. Meanwhile the cover says "Starting dev server…", with no Reload in its text; from ~92 s with
no answer "The dev server has not answered yet", and after the answer (4 s after one that came sooner) "The page has
not loaded yet", both with a Reload. No real project that does this is known.

Not this: a long first build. GETs that came during a warm-up and are answered at its end, long after it or
never, with GETs after it answered at once: 360 such servers, none later than before.

The numbers are the real `runPreviewWarmup` of both versions on a manual clock; the first two rows were seen in
Chromium too. The third row is pinned in `preview-warmup-slow-server.test.ts` ("a render with a 30 s timeout to an
API that is up at 40 s"): a repair turns that row's 60 s into about 44.

## Reproduce

In a Playground terminal, with no other server running:

```js
// slow.cjs: `node slow.cjs`. The page shows at ~100 s; before H07 at ~62 s.
const http = require('http');
let up;
http.createServer((req, res) => {
  const page = () => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><p>shown</p>');
  if (Date.now() - up < 60_000) setTimeout(page, 50_000);
  else page();
}).listen(4310, () => { up = Date.now(); });
```

## Tried, not taken

Go on probing while the document loads; a probe that came after it and is answered before it → load the page
anew. About 18 lines in the commit loop. Manual clock:

| server | now: page, GETs, server busy till | with it |
|---|---|---|
| 95 s for the first 102 s, then 3 s | 190 s, 23, 190 s | 109.8 s, 27, 194.4 s |
| 50 s for the first 60 s, then at once | 100 s, 13, 100 s | 63.6 s, 17, 108.8 s |
| 20 s always | 40 s, 6, 40 s | 40 s, 10, 57.6 s |
| 95 s always | 190 s, 23, 190 s | 190 s, 44, 282.4 s |
| one GET at a time, 5 s each | 15 s, 3, 15 s | 15 s, 5, 25 s |
| one GET at a time, 9 s each | 36 s, 4, 36 s | 36 s, 10, 90 s |

About twice the GETs for a server that is always slow, the case H07 is about, and 2.5 times for one that renders
a GET at a time in 9 s: the page's scripts and styles wait behind the extra probes there. It also ends "probe, then navigate".
