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
   what they put on the global stays for rifty (`__RIFTY_ASSETS_URL`) and for the main program: the browser's names go,
   the embedder's do not. Its lines may run before rifty loads, so the property tells whose it is
   (`isAssigned`, `@riftydev/io`): the browser's names are on the prototypes, not enumerable (an interface, after an
   assignment to it too), or native accessors. Its own functions there and `name` are enumerable data as an assignment
   is, so these nine are named; one a later Chromium adds stays visible and `builtin-lists.spec.ts` tells.
   Measured in Chromium 148; where another engine's name has none of these signs it stays visible, as before.
3. A child's global loses the embedder's names too, as before (ADR-0675 §5): a child is started with an `env`, where values
   go, and a Worker of its own; the main program shares the Worker the embedder set up, and has no other way to a function
   of its. Unchanged: a page, `createModuleLoader`, `runNodeEntry` and the plain runtime Worker (`spawnRuntime`) keep
   their names, with ADR-0675 §7 for `XMLHttpRequest`.
4. In every realm of ADR-0675 §1 a name Node has and a Worker keeps on a prototype (`queueMicrotask`, `structuredClone`,
   `atob`, `btoa`, `crypto`, `navigator`) becomes the global's own, enumerable, run on the global whatever its `this`:
   jest's environments and fake timers read own names only. So the first `AsyncLocalStorage` of a no-COI program (ADR-0636
   §5) wraps an own `queueMicrotask`, which can be put back after it: the Worker stays, before it was replaced.
5. rifty's own code reads such a name through `browserGlobals()`. A read off the global is a silent `undefined`: one made
   the registry proxy a foreign host and sent it a key of `.npmrc`. `check:browser-names` refuses it in every source of the
   Worker graphs, by `KEPT`; what a page or a starting Worker reads is named there.

## Consequences

- (+) The browser's names are in neither a program nor its children: a package takes Node's branch in both.
- (-) The embedder's code in that Worker, and `runtime.eval`, have no `self`, `postMessage` or `XMLHttpRequest` by name
  once programs run.
- (-) A bundler's `define` in the embedder's dev server is an assignment like the embedder's own: the main program sees it.
  A new name put there by `defineProperty` as a value that is not enumerable goes, as an interface would.

## Alternatives

- The names of the global as rifty loads, or of a clean Worker started for it: the first is late when the embedder's
  file imports rifty after its own lines, the second costs a Worker per sandbox.
- A list of the browser's names: a later Chromium adds one.
- Only `scheduler`, or a patch of jest: the next package reads another name.
- Hide for the time of a command and put back: a timer of an ended program, or two at once, see either set.
- The main program in a Worker of its own: `backlog/distribution/no-coi-node-process-realm`, larger, and not needed for this.
