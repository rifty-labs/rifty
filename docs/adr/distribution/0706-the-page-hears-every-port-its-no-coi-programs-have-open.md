# ADR 0706: The page hears every port its no-COI programs have open

Status: Accepted
Date: 2026-12

> TL;DR: `sandbox.runtime` tells `{ type: 'ports', ports: [{ port, previewUrl }] }`: all the ports open now, on each change, once each URL works. So `project.run('npm run dev')` has a preview.

## Context

Only `startBin` had a preview, of the one port it was asked for. A project command that serves (`npm run dev`) answered the project's processes, and the page's `/preview/<port>/` was 503: nothing told the page of the port. On Node any browser of the machine reaches it, and the terminal shows its number.

## Decision

1. **The owner tells the page the whole set** of ports its realm and its children (ADR-0693) have open: once per turn, only when it changed. Whole, not opened / closed: a listener that missed one is right after the next.
2. **An event, not a member of `project.run()`**: `startBin`, `runBin`, a command and `runtime.eval` share the Worker, and a port may outlive the call that led to it.
3. **Told once the Service Worker has confirmed the port**: its preview is mounted and a ping posted after the port's name is answered, so its URL works for an iframe and for a `fetch` in the handler. `startBin` and `restart()` give their URL no sooner. If the Worker goes during the wait, they fail (`WorkerTerminated`) and `preview.src` stays.
4. **The Worker's end tells an empty set**, before its `exit` event, to every listener in the order it happened, also where a listener caused it: `restart()`, `stopResident()`, a replaced Worker, a program that ended, `dispose()`.
5. A closed port leaves the set at once; its preview stays mounted while the Worker lives. A dev server that restarts opens it again, and a page that reloads in between is answered 502 by the preview, not 503 by a Service Worker that knows no owner. Not so a port from 49152 up, where `listen(0)` gets its own: it does not come back. A command that asks for such a number itself is taken for one of those: 503 while it is closed; the port `startBin` was asked for is not.

Where `startBin` refuses for want of a preview (no `'net'` part in the Service Worker, a page outside its scope), no `ports` event comes. On a page that no Service Worker controls it comes, as `startBin` answers there, and the URL is the host's page (`toolchain.dev-hmr` is `degraded`).

## Consequences

- Every port is told, also one a program opens for itself (Next's and Vite's helpers on a `listen(0)`): the embedder picks by number, or the first.
- Proof: `tests/no-coi/no-coi-ports-event.spec.ts`: a command's own port, its child's, a free one, a restart; each way a Worker ends; real `npm run dev` of Next 16 with a hot update.

## Corrections

- 2026-12-27: Decision 3 said a mounted preview is enough. A `fetch` goes to the Service Worker past the page's messages: beside another preview it was 503 for a port just named (8 of 120 while the page posted messages of its own; 0 of 240 without, 0 of 360 by iframe). A Service Worker that does not answer in 5 s (replaced meanwhile) holds the event no longer: the bridge names its ports to the next one itself.
