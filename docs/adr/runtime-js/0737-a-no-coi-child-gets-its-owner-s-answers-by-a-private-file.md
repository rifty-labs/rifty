# ADR 0737: A no-COI child gets its owner's answers by a private file

Status: Accepted (the user's decision, 2026-12-29)
Date: 2026-12-29

## Context

Without COI every synchronous question of a child process is an XHR through the Service Worker and the
page (ADR-0539): 0.7–0.8 ms, 1.9–2.1 with a busy owner, and it waits for the page's thread. A test of
MUI in vitest asks 58 342 times. ADR-0539 rejected an OPFS mailbox for its "storage dependency and
polling"; no numbers were taken. Amends it: the user agreed to the storage on 2026-12-29. Chromium 121 has `createSyncAccessHandle({ mode: 'readwrite-unsafe' })`:
two realms hold one file. `Atomics.wait` on a `WebAssembly.Memory({ shared: true })` sleeps without
isolation (Chromium 108, 148).

| Chromium 148, no COI | Service Worker | file |
|---|---|---|
| `stat`; the owner busy 5 ms of 10 | 0.67–0.83 ms; 1.9–2.1 | 0.03; 0.08–0.09 |
| vitest, one test of MUI | 64 s | 5.3 s |
| jest `-w 4`, css-loader | 108–118 s, 10–11 of 625 tests fail | 22–24 s, 2 |
| `npm run dev`, Vite + MUI, first start to the page | 8.8 s | 3.0–3.5 |
| `npm run build`, one jest process | same | same: no child asks |

Taken again on the finished change (2026-12-29, 8 cores, load 12–21, a profile on the disk, the ways in turn, two runs):

| Chromium 148, no COI | Service Worker | file |
|---|---|---|
| vitest, one test of MUI | 257 s, 109 s | 5.5 s, 7.2 s |
| `next dev`, start to a listening server | 11.8 s, 12.6 s | 1.2 s, 1.5 s |
| Vite + MUI in a child, start to the dependencies built | 15.3 s, 12.6 s | 3.5 s, 5.2 s |

## Decision

1. The question goes by a private `MessagePort`, the answer by a file of that child alone, in
   `.rifty-child-replies/` of the origin's OPFS. The rest of ADR-0539 stands: one owner, live files,
   the same request parser, 30 s, no retry, "outcome unknown".
2. Frame: number, length, hash, answer; the head is written last. `readwrite-unsafe` promises no order
   between handles, so a child takes a frame only with its question's number and a right hash
   (without the hash 17–19 % of 1 000 torn frames are taken).
3. The child waits by looking: 0.2 ms without a pause, then naps up to 1 ms. An owner silent for 1 s
   costs about 2 % of a processor.
4. The child writes zeros over an answer as it takes it, and keeps 64 KB: on a full disk the usual answer still
   fits (Chromium 148 then throws nothing, its `write` says 4294967288). What a dead tab can leave: one answer
   for each child it had. The file is removed after its child;
   an empty one its Worker still holds, with the next child's or by a later realm.
   A store at the root of the origin skips the directory in its look for an old layout. The directory is rifty's:
   a host's files there stay unless named as ours (`<uuid>.<number>`); a host's file of its name means the Service
   Worker's way.
   Never handed to another child: Chromium lets a busy Worker run 2 s after `terminate()`, and it would
   empty the next one's answer. One that waits by looking is busy (a synchronous XHR is cut off at once), so
   the owner leaves a mark of the end in the file, and the wait throws.
5. A file's name has its realm's, held by a Web Lock until the realm ends. A new realm removes files of
   realms whose lock is free, and nothing else in there. To ask for a lock, or `locks.query()`, throws a
   page out of the back/forward cache: so only for a file with an answer in it, whole or not, or an
   hour old.
6. The way is chosen once, at the child's start. No `readwrite-unsafe` (Chromium < 121), no storage, a
   full disk: the Service Worker, as before, and `Symbol.for('rifty.runtime-js.child-replies.v1')` of `realmRecord` says
   why. A disk that fills later: the owner holds an answer over 64 KB, and the child takes it by its question's
   number through the Service Worker; the question is not asked again.

## Why a third carrier (fault-classes §Class-kill)

| | shared ring (COI) | Service Worker | file |
|---|---|---|---|
| Whose answer | one question at a time, `Atomics` states | a port for each question | number |
| Whole answer | `Atomics` order | the platform's message | length and hash |
| Waits by | `Atomics.wait` | synchronous XHR | looks and naps |

Frames differ because the carriers promise different things: a common one would cost the ring a hash and
give the Service Worker nothing. One layer over them: bytes of a question → bytes of the answer, or no
answer; messages are `sync-rpc.ts`'s for all three. The ring's own reading of a reply (`sync-client.ts`)
joins it in a step of its own. No fourth carrier.

## Consequences

- The price: text of the project's files passes through the origin's storage, with `persistence: 'ephemeral'`
  too. A tab killed, or a sandbox disposed, with a child alive leaves its last answer there until a sandbox of
  the origin opened later first starts one.
- 64 KB of quota for each living child, and the size of its largest answer.
- A child whose Worker the Service Worker no longer intercepts (the host removed the registration) runs; by the
  Service Worker it is refused by name. The bridge at the sandbox's opening is still needed (ADR-0539 §1).
- The page's thread is no longer on the way: a blocked page does not stop a child.
- A page left while its child asks, then come back to: by the Service Worker the child ends with a 503
  (2 of 3, 3 of 3 in another run), by the file it goes on (3 of 3). A question still open after 30 s away is
  "outcome unknown", as with a blocked owner.
- A private window (incognito) keeps this storage in memory: 0.6–0.9 ms a call, no gain over the Service Worker.
- An owner that dies leaves no mark: a child waiting then has its Worker for 2.0 s more (by a synchronous XHR
  5–11 ms; Chromium 148), and runs none of the program in them.
- Both ways stay: nine child programs and the blocked owner run on both.

## Rejected

- One file for successive children: §4.
- A directory for each tab: an empty one tells neither its age nor whether its tab lives.
- Fewer questions by a wider memory of what files say: #1791, #1818 broke programs.
