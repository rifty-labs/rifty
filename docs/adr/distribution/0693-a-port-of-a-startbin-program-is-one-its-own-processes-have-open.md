# ADR 0693: A port of a startBin program is one its own processes have open

Status: Accepted
Date: 2026-12

> TL;DR: `next dev` opens its port in a process it forks. In no-COI each child tells the owner its open ports by the port it asks it for children (ADR-0673); `startBin` waits for the port in the program itself or in any process it started.

## Context

`startBin` heard the registry of the owner's realm alone. So `next dev` said `Ready` and was refused after 10 s, and a program that looks for a free port first (`nuxt dev`, `react-router-serve`: listen, then close in the callback) was refused at once as a foreign port. A port's Web Lock tells that somebody has it, not who.

## Decision

1. **A child tells its open ports**, the whole set, once per turn and only when it changed, on the host port it has (ADR-0673 §1); no answer, no numbering. A port closed in the turn that opened it is not told. The end of a child takes its ports back.
2. **The program is what its launch started.** The owner keeps for each child the one of its own realm it descends from. Those there before the launch (a `runtime.eval`'s) are another program: their port is not taken for the server's.
3. **`startBin` waits for the port** in the program or its processes, up to `startupTimeoutMs`, its own option, 30 s unless given: real `next dev` listens after 4–9 s on two to eight cores and 11 s on one (2026-12-27), and the 10 s it had refused it on a CI runner. A program that ended is refused at once, as before. The error names the option. A port the program closed again is not foreign, the wait goes on. The refusal names every port the program does have (a dev server that took the next free one).
4. The program's end stays ADR-0691's: a child holds it while it lives. A child with the port that dies while its parent lives (`next dev` starts its server anew) ends nothing: the preview answers 502 until the next one listens.

Rejected: asking the lock's holder over a channel. The owner makes and ends every child's Worker already, so it knows whose it is without a question.

## Consequences

- A port closed later than in its own turn is told as open: `startBin` can return just before the program opens it for good. The real searches run here (Vite 8, `react-router-serve`) end in that turn. A client that comes to such a probe holds its `close()`, in Node too.
- A child that outlives its parent in Node (`detached`, `unref()`) ends with that parent here, as in COI, its port with it.
- `runtime.eval` code beside a program is in its process, so a child it starts after the launch is the program's, its port too.
- Proof: `tests/no-coi/no-coi-resident-child-port.spec.ts`: a server in a child, in a grandchild, replaced, after a search for a free port, each beside live Node; another program's port. Real Next 16: `tests/no-coi/no-coi-ports-event.spec.ts`.
