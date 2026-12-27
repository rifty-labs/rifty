# ADR 0705: Without a table of ports a listening process holds its port's Web Lock

Status: Accepted (supersedes ADR-0186)
Date: 2026-12

> TL;DR: no-COI: `listen(port)` asks for the exclusive Web Lock `rifty:port:<n>` and has the port when it is granted. An owner that is not busy refuses at once; one that says nothing is waited for 2.3 s, then `EADDRINUSE`.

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
| `close()`, then the thread computes on | free as the turn ends |

## Decision

1. `listen(port)` requests the lock, and waits in its queue. The grant is the port. `close()`, the end of the program and the end of the realm let it go. The HTTP server's own hold of that lock (ADR-0676) is this one.
2. A held lock does not tell a living owner from one killed as it computed: Chromium lets that thread run on for 2 s. So the claimant asks on the port's channel, with the `probe` of ADR-0676. An answer is `EADDRINUSE`. No answer in 2 s and a margin (`PORT_LOCK_WAIT_MS`): `EADDRINUSE` too. It asks every 50 ms: of two that listen at one time the loser asks before the other serves.
3. The realm opens the port's channel in `listen` and keeps what comes until it serves: the kernel's backlog. The request of a client that was told of the port is not lost while the server computes on.
4. A claim holds its own program, not one that runs beside it in the realm.
5. `listen(0)` claims nothing, as before (backlog `listen-zero-one-port-in-two-processes`).
6. A page that is no secure context has no Web Locks, and no other realm that serves a port: the claim is won. An isolate has no servers at all (ADR-0557).

Rejected:

- A longer window: every `listen` waits it, and an owner may compute for longer.
- The lock with `ifAvailable`: clients ask for it too (`portHolder`), and 45 of 1094 claims of a free port were refused for one. A place in the queue is not.
- The kill told to the claimant by the parent: a second protocol to save 2 s after one kind of kill.

ADR-0671 rejected the lock for COI, where the table has every answer inside `listen`. Here it leaves the limits below in place of two servers on one port.

## Consequences

- `listen` on a free port takes 1 ms, not 100.
- `EADDRINUSE` beside an owner that computes comes as that one answers, after 2.3 s at the latest. The port of a process killed as it computed is had after 2 s, not 100 ms. An owner that calls `close()` and computes for more than 2.3 s still has the port.
- `getDefaultClaimWindowMs`, `setDefaultClaimWindowMs` and the `claim`/`claim-deny` channel are gone.
- Proof: `tests/no-coi/no-coi-port-owner.spec.ts`, one program in live Node and in rifty.
