# ADR 0731: Without a table of ports a listening process holds its port's Web Lock

Status: Accepted (supersedes ADR-0186)
Date: 2026-12

> TL;DR: no-COI: `listen(port)` asks for the exclusive Web Lock `rifty:port:<n>` and has the port when it is granted. An owner that is not busy refuses at once (`EADDRINUSE`); one that computes is waited for until it answers or lets go, 30 s at most.

## Context

Where processes share no memory (no-COI) there is no table of ports (ADR-0671). ADR-0186 had a claimant broadcast a `claim` and wait 100 ms for the owner's `claim-deny`. An owner that computed for longer did not answer: two servers on one port (#1830: a resident just relaunched). A server that told its port in the turn of `listen` had it 100 ms later: its client got `ECONNREFUSED`. Of two at one time both could win, or none.

A longer window repairs neither. A lock is held for its owner whatever that one's thread does.

Measured, Chromium 148, Workers, also nested ones:

| case | |
|---|---|
| free or taken, told after | ≤ 0.8 ms |
| two claimants | one has it, 300 of 300 |
| `terminate()` of an idle owner | free after ≤ 0.4 ms |
| `terminate()` of one that computes | free after 2.0 s |
| the same, its killer computes 5 s | free after 5.0 s |
| the same, a nested one, its parent computed too | free after 4.0 s |
| `close()`, then the thread computes on | free as the turn ends |

## Decision

1. `listen(port)` requests the lock, and waits in its queue. The grant is the port. `close()`, the end of the program and the end of the realm let it go. The HTTP server's own hold of that lock (ADR-0676) is this one.
2. A held lock does not tell a living owner from one killed as it computed: Chromium lets that thread run on for 2 s of its killer's thread, so for any time. So a short clock does not decide: the claimant asks on the port's channel, with the `probe` of ADR-0676, and an answer is `EADDRINUSE`. Silence is waited out: the lock of a killed owner comes, a living one answers when it is free to. After 30 s (`SILENT_OWNER_MS`) it is `EADDRINUSE`: the owner may wait for the claimant with its thread blocked (`Atomics.wait`, a loop of `existsSync`). It asks every 50 ms: of two that listen at one time the loser asks before the other serves. A refusal that is there when the lock is granted wins: Node's `listen` was refused at the call.
3. The realm opens the port's channel in `listen` and keeps what comes until it serves. The request of a client that was told of the port is not lost while the server computes on. But the port's last owner may have run a kept request before it closed. So the new one runs none: it tells the client `again`, which sends anew unless it was accepted, or given up meanwhile. An `accept` goes out in the turn that hears the request, so before the lock is let go; the client waits `LAST_FRAMES_MS` (100 ms) for its delivery only. A body is not read before the `accept`: it is sent whole.
4. A claim holds its own program, not one that runs beside it in the realm. It ends in the tick that gives its server the port: a second `listen` of the realm never finds the port free in between.
5. `listen(0)` claims nothing, as before (backlog `listen-zero-one-port-in-two-processes`).
6. A page that is no secure context has no Web Locks, and no other realm that serves a port: the claim is won. An isolate has no servers at all (ADR-0557).

Rejected:

- A longer window: every `listen` waits it, and an owner may compute for longer.
- Kept requests run by the new owner: one `POST` ran in both processes, 120 of 120, when the owner answered one request and closed while the claimant computed.
- The lock with `ifAvailable`: clients ask for it too (`portHolder`), and 45 of 1094 claims of a free port were refused for one. A place in the queue is not.
- `EADDRINUSE` after 2.3 s of silence: with a killer that computes, the port of a dead process was refused, and `restart()` of a resident with a busy child never ended.
- The kill told to the claimant by the parent: a second protocol to save 2 s after one kind of kill.

ADR-0671 rejected the lock for COI, where the table has every answer inside `listen`. Here it leaves the limits below in place of two servers on one port.

## Consequences

- `listen` on a free port takes 1 ms, not 100.
- `EADDRINUSE` beside an owner that computes comes as that one answers: after 30 s at the latest. The port of a process killed as it computed is had after 2 s, not 100 ms, later if its killer computes; `EADDRINUSE` if that one computes for more than 30 s. An owner that computes and calls `close()` in one turn leaves the port, and the requests that wait, to the one that waits (Node: `EADDRINUSE`, `ECONNRESET`). A client that gives a request up and asks again just as it is run there may have it run twice, in Node once. A client told `again` whose `accept` of the last owner is under way for more than 100 ms is let in by both: a request runs twice, a socket's bytes (ADR-0707) reach both servers.
- Chromium refuses a page's locks in a debugger's pause; no refusal was seen in a Worker, where `listen` runs. A claim refused so would be asked again, from the end of the queue.
- The claim's timers are the host's, taken as the module loads: a program's fake clock (sinon, jest) does not move them.
- `getDefaultClaimWindowMs`, `setDefaultClaimWindowMs` and the `claim`/`claim-deny` channel are gone.
- Proof: `tests/no-coi/no-coi-port-owner.spec.ts`, one program in live Node and in rifty.
