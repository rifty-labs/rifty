---
area: net
status: draft
title: A preview program that declares a browser global's name at its top breaks the WebSocket bridge
created: 2027-01-01
why: the bridge's script reads the browser's globals by name, when a socket is made and in the text it puts before a `blob:` Worker's program; a program's own top-level `const URL` or `class EventTarget` is what it then reads
user_story: As a developer of a page or a Worker with a `const URL = 'ws://…'` at its top, I want its WebSocket to open in the preview as on localhost, but today it throws, ends with 1006 or hears nothing
epic: fault-honest-sw-preview
sources: ["audit 2026-12-29, C09 (S4)", "#2252, not merged"]
code: [packages/net/src/ws/browser-client-script.ts]
---

## Context

Compat ⚠️ row "WebSocket of a page in the preview" names it. Measured on main `5dcae5351a`, Chromium (Playwright
1.60), 2027-01-01, by a generated sweep: every name of the global and its prototypes × `var N`, `var N = <the
browser's>`, `function`, `const`, `let`, `class`, then a socket that sends a `Blob` and `hi`, hears both and closes.
Beside each, the same program without rifty. Of 14 010 rows (single names):

| realm | names | rows | broken without rifty | work on main | fail on main |
|---|---|---|---|---|---|
| page | 1240 | 7440 | 38 | 7344 | 58 |
| classic Worker | 381 | 2286 | 24 | 2180 | 82 |
| `SharedWorker` | 333 | 1998 | 22 | 1897 | 79 |
| module Worker | 381 | 2286 | 22 | 2254 | 10 |

What fails on main (c/l/k/f = `const`, `let`, `class`, `function`; `const N = 1`, `let N;`). Rows with * are of 27 more
programs that read neither `Blob` nor `globalThis` themselves, as the sweep's does:

| what happens | page | classic Worker, `SharedWorker` |
|---|---|---|
| stops before its first line, `ReferenceError` | | `Object` c l k, `globalThis` c l* k (a module Worker too) |
| `TypeError` from the prefix | | `Object` f (a module Worker: also `var`, and a `var globalThis`*) |
| the browser's own socket, no word | `URL` k f | `URL`, `Math` c l k f; `EventTarget`, `BroadcastChannel`, `RegExp` c l k; `globalThis` f; `importScripts` in any way |
| `new WebSocket` throws | `Object`, `Array`, `Math`, `Promise`, `BroadcastChannel` c l k f; `String` c l k; `URL`, `AbortController` c l; `origin` f | `Array`, `String`, `Promise` c l k f; `AbortController` c l; `BroadcastChannel`, `origin` f |
| a handler or `send` throws (in a `SharedWorker` nothing is seen) | `ArrayBuffer`, `TextEncoder`, `Event`, `MessageEvent` c l k f; `CloseEvent` k f | the same; `clearTimeout` by any `var`; `EventTarget` f and `setTimeout` by any `var` (in a `SharedWorker` the echo still comes) |
| `new WebSocket` throws: `Invalid URL`* | `var origin = { x, y }`, `'left'` | the same |
| ends with 1006 | `navigator` c l k f; `var origin` of another site* | the same; `var navigator` empty or of any other value*; `var origin` empty or `0`* (on a page both work) |
| each `send` throws (in a `SharedWorker` nothing is seen)* | `Blob` c | `Blob` c |
| asks the page's own server for `undefined` beside the page, whatever the address (by the code; the sweep's server answers any) | `String` f | |
| a `send` of the program's own `new Blob(…)` throws (in a `SharedWorker` nothing is seen) | `Blob` k f | `Blob` k f |
| a `send` behind a `Blob`, but of a typed array or `DataView`, throws (in a `SharedWorker` nothing is seen) | `structuredClone` c l k | `structuredClone` c l k and an empty `var` |
| what is sent behind a `Blob`, but a typed array or `DataView`, is lost, no word (by the code it goes as `undefined`, which the server's side drops) | `structuredClone` f | `structuredClone` f |

By the code, where `binaryType` is the default `blob`, a binary message comes in a program's own empty `class` or `function
Blob`, without its data, and with an empty `let Blob` as an `ArrayBuffer`.

The two other rows of a module Worker, `Blob` k f, are no matter of names: the bridge passes an object it is given as it
is, the browser sends `[object Object]`.

The sweep's `var` is empty or holds the browser's value. With a value of the program's own (`var N = 1`, `var URL =
'ws://…'`, 47 more programs) it breaks as `const` does on a page, there and in a classic Worker and a `SharedWorker`: `URL`,
`String`, `Object`, `Array`, `Math`, `Promise`, `BroadcastChannel`, `AbortController`, `Event`, `MessageEvent`, `ArrayBuffer`,
`TextEncoder`, `Blob`; by the code `structuredClone` too, behind a `Blob`. `let N = 1` breaks as `const` does.

A name that holds the browser's value does no harm on a page (`const URL = window.URL`*), nor does a `var navigator` or
`var origin` in a Worker. In a classic Worker and a `SharedWorker` `const URL = self.URL`* does, in those and a module Worker
`const Object = self.Object`*: rifty's script reads them before the line that gives the value.

By the code, not seen by the sweep: a `class` or `function AbortController` throws behind the `close` event, and its
channels stay open; in a classic Worker and a `SharedWorker` a `function
RegExp` breaks a socket to any host or port but the site's.

## Why #2252 did not close it

Branch `t3/fix-c09-worker-ws-bridge-shadowed-globals`, `c443fbbfa1`: `install` takes each global once, as a property of
the global object (`var { URL, … } = this`), and the Worker's prefix names nothing. Three rounds of review each found
what works on main and not there (5, 2, 1):

- The class has no list. Each round checked the names known by then.
- A Worker inherits `navigator`, `origin`, `location`, `self`, `setTimeout`, `clearTimeout`, `structuredClone` and
  `importScripts` from `WorkerGlobalScope.prototype`. A program's `var` of one is an own property, `undefined` until its
  line runs: taken at the start, it is empty for good. main reads it later and works (`var origin = location.origin`).
- Names break in pairs: with `var origin` mended by `location.origin`, `var origin` beside `var location` is left.
- A classic Worker's top-level `function URL() {}` replaces the browser's before any line of the prefix, in the same
  script. A word in the console was added for it: it threw beside a `function console`, and named 27 of Firefox's own
  functions on each page, whose text is `{\n    [native code]\n}`.
- The program as a second script behind the bridge is further from the browser: another `SyntaxError` text, stack and
  `filename`.
- Size: main 13 415 characters, its budget 13 500 (`tests/integration/websocket-bridge-minified.test.ts`), the branch
  13 866 under the 13 900 granted to it.

The sweep on the branch (same rows, and each pair of the names the script reads, `var`/`var =`/`function`, in a
classic Worker and a `SharedWorker`: 15 507):
of the 229 single names that fail on main 172 work, 40 fail as on main, 17 otherwise, and none that works on main fails.
Of the pairs 967 work that did not, 4146 fail as on main, 674 otherwise, and 6 work on main alone: `var origin = <the
browser's>` beside a `var` or `function location`, classic and `SharedWorker`, 1006.

A start for the next try, measured, not reviewed: "what was taken, or if it is empty what main would read"
(`navigator || scope.navigator`, as the branch does; for `origin` `new URL(!opaque && (origin || scope.origin) || baseUrl())`).
+11 characters, 13 877; in the same sweep no row works on main and not there.

Found beside: `preview-address-script.ts` reads the globals as late (by the code); the bridge's plain object, above. Not run on the branch: Vite's HMR, webpack, Next.

The sweep (scripts, TSV): `fixes-3/evidence/C09/review/sweep-generated/` of the fixes' manager, not in the repo.

## Next

RED first: `tests/browser-unit/preview-shadowed-globals.spec.ts` of the branch. A fix is proven by the generated sweep, names
taken from the global itself and pairs of those the script reads, with no row that works on main and not on it; not by a
list of names.
