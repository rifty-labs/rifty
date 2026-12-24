---
area: perf
status: draft
title: Next's dev server spends a third of an edit in synchronous waits for the kernel
created: 2026-12-24
why: In three measured runs an edit under `next dev` took 1.4–2 times Node's time, and a third of the busy time was synchronous waits for the kernel
sources: [next 16.5.3 `next dev --webpack` in the COI Workbench, CDP profile of one edit 2026-12-24, next/dist/lib/fs/rename.js, next/dist/lib/fs/write-atomic.js]
code: [packages/kernel/src/ipc/sab-ring.ts]
---

## Context

`next dev --webpack`, edit of `app/page.js`, seen in the page (Chromium 148, load 40–65, 3 runs): median 0.54–0.79 s, Node 0.39 s.
The TypeScript and Tailwind project of `next-dev-webpack` took 6–14 s; the difference is not explained.

CPU profile of the dev server's Worker over one edit, three runs on main: 560–760 ms busy, 202–252 ms of it in
`waitReply` (`sab-ring.ts`), the synchronous wait for a kernel reply (mostly file calls; those without a guest frame are not identified). By the caller nearest to the wait:

| caller | ms per edit | separate waits |
|---|---|---|
| `renameSync` of Next's atomic write (`lib/fs/rename.js`) | 67–85 | 16 |
| no guest frame on the stack (rifty's own deferred work) | 67–102 | 35–42 |
| `deleteFromRequireCache` | 4–26 | 8–9 |
| `writeFileAtomic` | 11–22 | 10–13 |
| `loadManifest`, `requirePage`, loaders | 7–25 | 2–6 |

A rename costs 4–5 ms on average, 9–22 ms at worst; another wait about 1–2 ms.

## Question

What makes one rename several times an ordinary call, and whose are the waits with no guest frame?
Not measured: the calls' share on a quiet machine, the number of ring round trips in one rename, Turbopack.
