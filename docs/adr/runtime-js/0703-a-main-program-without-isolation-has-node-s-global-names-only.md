# ADR 0703: A main program without isolation has Node's global names only

Status: Accepted
Date: 2026-12-27

> TL;DR: a Worker rifty starts to run programs is rifty's, whoever wrote its entry file. The no-COI toolchain Worker
> loses the browser's names once it can run a program, as its child processes do (ADR-0675 §1). Amends ADR-0675 §6.

## Context

ADR-0675 §6 left the Worker behind `workerUrl` its names, as the embedder's file may use `self` there. Without isolation
the main program runs in it, so `node x.js` saw 346 global names and its child process 133. jest 30 in its default
environment failed in every file: `@sinonjs/fake-timers` reads the global's `scheduler`, a browser getter, off a global
of its own (`Illegal invocation`).

## Decision

1. The no-COI owner calls `installGuestRealm()` as it installs what runs programs (`no-coi-program-core.ts`), before
   the console's `require`: before a project command, `runBin`, `startBin` and `runtime.eval`, which all wait for it.
2. The embedder's own lines in its Worker file run before that. What they take (`const { postMessage } = self`) works on;
   what they put on the global rifty still reads (`__RIFTY_ASSETS_URL`).
3. Unchanged: a page, `createModuleLoader`, `runNodeEntry` and the plain runtime Worker (`spawnRuntime`) keep their names,
   with ADR-0675 §7 for `XMLHttpRequest`.

## Consequences

- (+) One rule for a program and its children. A package takes Node's branch in both.
- (-) The embedder's code in that Worker, and `runtime.eval`, have no `self`, `postMessage` or `XMLHttpRequest` by name
  once programs run.

## Alternatives

- Only `scheduler`, or a patch of jest: the next package reads another name.
- Hide for the time of a command and put back: a timer of an ended program, or two at once, see either set.
- The main program in a Worker of its own: `backlog/distribution/no-coi-node-process-realm`, larger, and not needed for this.
