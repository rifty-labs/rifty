# ADR 0634: A guest Worker realm has Node's global names only; rifty reads the browser's from one parked record

Status: Accepted
Date: 2026-12-23

> TL;DR: before the first guest code of a Worker realm, every global Node 24.16.0 lacks is deleted from `globalThis` and its prototypes, so a package that tells a browser by `XMLHttpRequest`, `importScripts` or `self` takes its Node branch. The few of them rifty reads later are parked under a symbol (`hostGlobals()`). Kept: `DOMMatrix`, `ImageData`, `Path2D`, `close`.

## Context

A guest program shares its realm's `globalThis` with the Worker. Packages choose a build by presence:
axios tries `xhr`, `http`, `fetch` and took the browser's `XMLHttpRequest` — requests to the project's
own server left the sandbox, and a CORS error came where Node has an answer; emscripten loaders take
`importScripts` for a Worker. A guest `addEventListener('error')` could cancel rifty's own handling
of an uncaught error.

## Decision

1. **Node's names stay, the rest goes** (`internal/browser-globals.ts`): the list is Node's, not the
   browser's, so what the next Chromium adds is hidden too. `__*` names are rifty's own. A global the
   embedder's Worker script assigned (enumerable data, not a native function) is its programs'.
2. **Deleted, not shadowed**: `'self' in globalThis` is `false` and a program may define the name (jsdom,
   happy-dom, `globalThis.self = globalThis`). Only what cannot be deleted is an own writable
   `undefined`: `PERSISTENT`, `TEMPORARY`, and the methods of `EventTarget.prototype`, which Node's
   own `EventTarget` needs.
3. **When**: once per realm, after rifty's listeners, before its first guest code —
   `createRuntimeProgram`, `runNodeEntry`, `bootNodeServer`.
4. **rifty's own reads** go through `hostGlobals()` (io): the parked `Worker`, `XMLHttpRequest`,
   `WorkerGlobalScope`, `location`, `crossOriginIsolated`, `postMessage`; before the parking, the
   realm's own. A symbol on `globalThis`, as `HOST_FETCH`: a Worker's bootstrap and its entry can hold
   two copies of io. It hides nothing from a program that looks for it.
5. **Kept.** `DOMMatrix`, `ImageData`, `Path2D`: pdfjs-dist takes them in Node from
   `@napi-rs/canvas`, a native module rifty refuses; without them its text extraction, which works,
   would stop. `close`: how a realm ends itself, the one exit the kernel attests.

## Consequences

- A guest in a page realm (no Worker) keeps the page's globals: they are the embedder's.
- `navigator` stays the browser's object (`backlog/runtime-js/browser-host-guest-navigator`).
- A no-COI toolchain realm runs one command after another: a global a program defined is still there
  for the next (`backlog/distribution/no-coi-node-process-realm`).
- An embedder's own Worker script shares the realm: what it uses after its first program it binds at
  load.
- New rifty code that reads a browser global after boot takes it from `hostGlobals()` or binds it at
  load; `guest-globals` specs name what a program sees, not what rifty reads.

## Alternatives

- Hide only the names packages are known to look for: every new package is a new bug.
- A Proxy or `with` scope per module: `globalThis` itself still shows them, and every global read pays.
- Shadow with `undefined` everywhere: `'XMLHttpRequest' in globalThis` stays `true`.
