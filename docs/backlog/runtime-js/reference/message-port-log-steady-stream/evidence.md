# Port log under a steady stream — evidence

Node v24.16.0, one thread, the real `PortLogWriter`/`PortLogReader` (main 208a093773, 2026-12-31). `acceptance.ts`: first row red on main, second green; with `wrap-fix.patch` the reverse.

## Committed vs unread (audit repro `i03.mts`)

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

## postMessage cost (ring hot path, median of 25 interleaved rounds, load ~30)

100 B, window 2: main 642–723 ns, fix 657–783 ns (wrap every other record), fix with the 64 KiB floor of the patch 651–728 ns. 1 KB and 50 KB: fix faster (main commits fresh pages).
