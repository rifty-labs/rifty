# Port log under a steady stream — evidence

Node v24.16.0, one thread, the real `PortLogWriter`/`PortLogReader` (main 208a093773, 2026-12-31). `acceptance.ts`: first row red on main, second green; with `wrap-fix.patch` the reverse.

## Committed vs unread

| traffic | main | WRAP fix |
|---|---|---|
| window 1, 3000 × 50 KB | 0.10 MiB | 0.10 MiB |
| window 2, 3000 × 50 KB (unread ≤ 0.10 MiB) | 64.00 MiB | 0.10 MiB |
| window 8, 3000 × 50 KB (unread ≤ 0.38 MiB) | 64.00 MiB | 0.40 MiB |
| window 2, 20 000 × 5 KB | 64.00 MiB | 0.07 MiB |
| bursts of 50 heard whole, 10 000 × 50 KB | 2.40 MiB | 2.40 MiB |

## Price of the WRAP fix

Stream (window 2, 100 × 50 KB), then the listener stalls with 401 unread:

```
main: committed 23.86 MiB; of 401 unread, 401 read synchronously, then 'none'
fix:  committed 0.10 MiB; of 401 unread, 2 read synchronously, then 'gap'
```

`gap` = `receiveMessageOnPort` throws `NotImplementedError('worker_threads.receiveMessageOnPort.unread')`; the `'message'` listener still gets all.

## Cost of a message in the log alone, not of `postMessage` (5 runs, each a median of 25 interleaved rounds)

100 B, window 1: main 608–702 ns, patch 680–765. 100 B, window 2: main 642–723, patch 651–728. 100 B, window 8: main 654–766, patch 639–834. 1 KB, window 2: main 900–1218, patch 802–1064.
