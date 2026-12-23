# Fetch owner

`install.ts`: `nodeFetch`, the `fetch` part an entry hands in (ADR-0622): the generated undici classes as Node's globals. `../fetch-globals.ts` installs it, or io's `fetchAbsent`, with what every realm keeps (host fetch, web streams).
`dispatcher.ts`: undici's fetch algorithm and dispatcher, loaded by the first request that takes them, over `node:http`'s route, for the project's own servers and npm `undici` (ADR-0633).
`network.ts`: browser transport, explicit ceilings, one response body/ref.
`platform.ts`: proxy identity, warning and USV bindings. Abort and finalization use Node stream state (ADR-0613).
`@riftydev/io` host fetch: browser resource I/O across independently bundled entries.
`generated/`: pinned upstream class graph (`classes.js`, at boot) and algorithm (`algorithm.js`, with `dispatcher.ts`), source hashes, license; generator only.

No native Body-consumer wrappers, socket implementation or guest-package patches.
ADR-0541; differential proof: `tests/browser-unit/node-fetch-guest.spec.ts`.
